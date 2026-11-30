/**
 * @vaultore/core - Workflow Parser
 *
 * BRICK-002: Parses workflow notes into structured data
 *
 * Responsibilities:
 * - Extract and validate frontmatter
 * - Parse ore:* code blocks into Cell objects
 * - Extract existing outputs from HTML comments
 * - Reconstruct workflow from parts
 */

import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { errorMessage } from "../errors";
import {
  Workflow,
  WorkflowFrontmatter,
  WorkflowFrontmatterSchema,
  Cell,
  CellType,
  CellAttributes,
  CellOutput,
  OutputMeta,
  TIMEOUT_RULE,
  isTimeoutSeconds,
} from "../types";

// =============================================================================
// CONSTANTS
// =============================================================================

const FRONTMATTER_REGEX = /^---\n([\s\S]*?)\n---/;

/**
 * Whether already-parsed frontmatter marks a note as a workflow (`ore: true`).
 * For hosts that hold parsed frontmatter, such as Obsidian's metadata cache;
 * isWorkflow() applies the same rule to note text.
 */
export function isWorkflowFrontmatter(frontmatter: unknown): boolean {
  return (
    typeof frontmatter === "object" &&
    frontmatter !== null &&
    (frontmatter as Record<string, unknown>).ore === true
  );
}
/**
 * Strip leading/trailing separators without an anchored quantifier.
 *
 * `/\/+$/` and friends backtrack across every starting offset, which is
 * quadratic on a long run of separators (CodeQL js/polynomial-redos). These
 * loops are linear and say the same thing.
 */
export function stripTrailing(value: string, ...separators: string[]): string {
  let end = value.length;
  while (end > 0 && separators.includes(value.charAt(end - 1))) end -= 1;
  return value.slice(0, end);
}

export function stripLeading(value: string, ...separators: string[]): string {
  let start = 0;
  while (start < value.length && separators.includes(value.charAt(start))) start += 1;
  return value.slice(start);
}

/**
 * First `[[…]]` target in a line, found by scanning rather than by
 * `/\[\[([^\]]+)\]\]/` — that pattern rescans to end of input for every `[[`
 * it fails to close (CodeQL js/polynomial-redos).
 */
export function extractWikilink(line: string): string | undefined {
  const open = line.indexOf("[[");
  if (open === -1) return undefined;
  const close = line.indexOf("]]", open + 2);
  if (close === -1) return undefined;
  const inner = line.slice(open + 2, close);
  return inner.length > 0 ? inner : undefined;
}

const OUTPUT_OPEN = "<!--";
const OUTPUT_MARKER = "ore:output:";
const OUTPUT_CLOSE = "-->";

/**
 * Every `<!-- ore:output:<id> … -->` block, found by scanning.
 *
 * This replaced a regex: `/<!--\s*ore:output:(\S+)\n([\s\S]*?)-->/g` rescans
 * across every following marker before failing to find its newline, which is
 * quadratic on a note full of unterminated comments (CodeQL js/polynomial-redos
 * — 50k of them took 16.6s). Bounding the id character class made it fast in
 * practice but left the pattern flagged, and a scan is both linear and easier
 * to reason about.
 */
export function findOutputBlocks(
  content: string
): Array<{ cellId: string; body: string }> {
  const blocks: Array<{ cellId: string; body: string }> = [];
  let cursor = 0;

  while (cursor < content.length) {
    const open = content.indexOf(OUTPUT_OPEN, cursor);
    if (open === -1) break;

    let idStart = open + OUTPUT_OPEN.length;
    while (idStart < content.length && (content[idStart] === " " || content[idStart] === "\t")) {
      idStart += 1;
    }

    if (!content.startsWith(OUTPUT_MARKER, idStart)) {
      cursor = open + OUTPUT_OPEN.length;
      continue;
    }
    idStart += OUTPUT_MARKER.length;

    const newline = content.indexOf("\n", idStart);
    if (newline === -1) break;

    const close = content.indexOf(OUTPUT_CLOSE, newline + 1);
    if (close === -1) break;

    const cellId = content.slice(idStart, newline);
    // The original regex required a non-whitespace id, so an empty or padded
    // one was simply not a match.
    if (cellId.length > 0 && !/\s/.test(cellId)) {
      blocks.push({ cellId, body: content.slice(newline + 1, close) });
    }

    cursor = close + OUTPUT_CLOSE.length;
  }

  return blocks;
}

/** The most characters a cell id may have (Ore §5.3). */
const MAX_ID_LENGTH = 64;

/**
 * Why `id` cannot be a cell id, or undefined when it can (Ore §5.3): one to 64
 * characters from `A`-`Z`, `a`-`z`, digits, `_` and `-`, the first a letter or
 * digit, and not a reserved name. An id is a file name (§9.2), a `{{id}}`
 * template and a command-line argument, so the set is these characters
 * exactly: a class that follows Unicode would let `café` through, and a
 * leading `-` reads as an option. Reserved are `run`, whose file is the run's
 * record, and the names Windows keeps for devices, which are no file names
 * there whatever their extension.
 */
function idFault(id: string): string | undefined {
  const named = `Cell id ${JSON.stringify(id)}`;
  const [first] = id;
  if (first !== undefined && !/^[A-Za-z0-9]$/.test(first)) {
    return `${named} starts with ${JSON.stringify(first)}: an id starts with a letter or digit`;
  }
  for (const char of id) {
    if (!/^[A-Za-z0-9_-]$/.test(char)) {
      return `${named} contains ${JSON.stringify(char)}: an id holds only the letters A-Z and a-z, digits, "_" and "-"`;
    }
  }
  if (id.length > MAX_ID_LENGTH) {
    return `${named} has ${id.length} characters: an id has at most ${MAX_ID_LENGTH}`;
  }

  // Reserved in any letter case (Ore §5.3): a file system that ignores case
  // makes `Run.json` the run's record as well.
  const folded = foldCase(id);
  if (folded === "run") {
    return `${named} is reserved: its output would be run.json, the run's own record`;
  }
  if (/^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/.test(folded)) {
    return `${named} is reserved: Windows keeps this name for a device, so it cannot be a file name there`;
  }
  return undefined;
}

/**
 * `id` with `A`-`Z` in lower case and every other character as it is. The
 * letters of an id are these 52 only, so nothing a locale or Unicode would
 * fold differently is touched.
 */
function foldCase(id: string): string {
  return id.replace(/[A-Z]/g, (letter) => String.fromCharCode(letter.charCodeAt(0) + 32));
}

const CELL_REGEX = /```ore:(ts|shell|ai|py|go)([^\n]*)\n([\s\S]*?)```/g;
const CELL_ATTR_REGEX = /(?:^|[ \t])(\w+)=(?:"([^"]*)"|'([^']*)'|\[([^\]]*)\]|(\S+))/g;

/**
 * Capture group `group` of `match`, for a group its pattern always fills.
 *
 * The type says any group may be missing; for these it cannot be, so a
 * missing one means the pattern was changed and the parser with it is wrong.
 */
function captured(match: RegExpMatchArray, group: number): string {
  const value = match[group];
  if (value === undefined) {
    throw new Error(`Parser bug: capture group ${group} of a match at ${match.index ?? "?"} is empty`);
  }
  return value;
}

/** The `key=value` attributes of a fence line, as written; a later key wins. */
function readAttributes(attrString: string): Record<string, string> {
  const attrs: Record<string, string> = {};

  let match: RegExpExecArray | null;
  CELL_ATTR_REGEX.lastIndex = 0;

  while ((match = CELL_ATTR_REGEX.exec(attrString)) !== null) {
    const [, , doubleQuoted, singleQuoted, bracketed] = match;
    // One of the four alternatives always matches, so one value is there.
    attrs[captured(match, 1)] = doubleQuoted ?? singleQuoted ?? bracketed ?? captured(match, 5);
  }

  return attrs;
}

/**
 * Where the fenced block of cell `cellId` ends in `content`, or undefined when
 * the note has no such cell. The id is read from the fence the way `parseCells`
 * reads it, so it is compared whole.
 */
function findCellBlockEnd(content: string, cellId: string): number | undefined {
  // Its own expression: CELL_REGEX is shared and stateful, and a parse that
  // threw part-way through a note leaves its position behind.
  const cellRegex = new RegExp(CELL_REGEX.source, "g");

  let match: RegExpExecArray | null;
  while ((match = cellRegex.exec(content)) !== null) {
    if (readAttributes(captured(match, 2).trim()).id === cellId) {
      return match.index + match[0].length;
    }
  }
  return undefined;
}

// =============================================================================
// PARSER CLASS
// =============================================================================

export class WorkflowParser {
  /**
   * Parse a complete workflow from markdown content
   */
  parse(content: string, path: string): Workflow {
    const frontmatter = this.parseFrontmatter(content);
    const cells = this.parseCells(content);
    const outputs = this.parseOutputs(content);

    return {
      path,
      frontmatter,
      cells,
      outputs,
      rawContent: content,
    };
  }

  /**
   * The frontmatter as written, unvalidated. `parseFrontmatter` returns the
   * schema's view, which drops keys it does not know.
   */
  parseRawFrontmatter(content: string): unknown {
    const match = content.match(FRONTMATTER_REGEX);
    if (!match) return undefined;
    try {
      return parseYaml(captured(match, 1));
    } catch {
      return undefined;
    }
  }

  /**
   * Check if content is a valid workflow
   */
  isWorkflow(content: string): boolean {
    const match = content.match(FRONTMATTER_REGEX);
    if (!match) return false;

    try {
      return isWorkflowFrontmatter(parseYaml(captured(match, 1)));
    } catch {
      return false;
    }
  }

  /**
   * Why a note that says `ore: true` is still not a workflow: its frontmatter
   * is not valid YAML, which isWorkflow() can only answer with false. Undefined
   * for every other note.
   */
  workflowFrontmatterError(content: string): string | undefined {
    const match = content.match(FRONTMATTER_REGEX);
    if (!match) return undefined;
    const yaml = captured(match, 1);
    if (!/^ore:\s*true\s*(#.*)?$/m.test(yaml)) return undefined;
    try {
      parseYaml(yaml);
      return undefined;
    } catch (e) {
      return `Invalid YAML: ${errorMessage(e)}`;
    }
  }

  /**
   * Parse and validate frontmatter
   */
  parseFrontmatter(content: string): WorkflowFrontmatter {
    const match = content.match(FRONTMATTER_REGEX);
    if (!match) {
      throw new ParserError("No frontmatter found", 0);
    }

    let yaml: unknown;
    try {
      yaml = parseYaml(captured(match, 1));
    } catch (e) {
      throw new ParserError(`Invalid YAML: ${String(e)}`, 0);
    }

    const result = WorkflowFrontmatterSchema.safeParse(yaml);
    if (!result.success) {
      const issues = result.error.issues
        .map((i) => `${i.path.join(".")}: ${i.message}`)
        .join(", ");
      throw new ParserError(`Invalid frontmatter: ${issues}`, 0);
    }

    return result.data as WorkflowFrontmatter;
  }

  /**
   * Parse all ore:* code blocks into Cell objects
   */
  parseCells(content: string): Cell[] {
    const cells: Cell[] = [];

    let match: RegExpExecArray | null;
    CELL_REGEX.lastIndex = 0;

    while ((match = CELL_REGEX.exec(content)) !== null) {
      const rawBlock = match[0];
      const type = captured(match, 1) as CellType;
      const attrString = captured(match, 2);
      const cellContent = captured(match, 3);

      const beforeMatch = content.slice(0, match.index);
      const startLine = beforeMatch.split("\n").length;
      const endLine = startLine + rawBlock.split("\n").length - 1;

      const attributes = this.parseAttributes(attrString.trim(), type, startLine);

      cells.push({
        attributes,
        content: cellContent.trim(),
        startLine,
        endLine,
        rawBlock,
      });
    }

    // Validate unique IDs, and unique output files. A cell's files are named
    // after its id as written (Ore §9.2), so two ids that differ only in
    // letter case are one file where case is ignored (the macOS and Windows
    // defaults): the later cell's record would replace the earlier one's
    // while both callouts link to it. Ids are still compared exactly
    // everywhere else: `depends=[Fetch]` does not name a cell `fetch`.
    const ids = new Set<string>();
    const spellings = new Map<string, string>();
    for (const cell of cells) {
      const id = cell.attributes.id;
      if (ids.has(id)) {
        throw new ParserError(`Duplicate cell ID: ${id}`, cell.startLine);
      }
      ids.add(id);

      const twin = spellings.get(foldCase(id));
      if (twin !== undefined) {
        throw new ParserError(
          `Cells ${twin} and ${id} differ only in letter case, and their output files are one file where case is ignored: rename one`,
          cell.startLine
        );
      }
      spellings.set(foldCase(id), id);
    }

    // Validate dependencies
    for (const cell of cells) {
      for (const dep of cell.attributes.depends ?? []) {
        if (!ids.has(dep)) {
          throw new ParserError(
            `Cell ${cell.attributes.id} depends on unknown cell: ${dep}`,
            cell.startLine
          );
        }
      }
    }

    // A cycle has no order to run in: Ore §5.3 and §10 make it a validation
    // error, so no cell runs.
    const cycle = findDependencyCycle(cells);
    if (cycle) {
      const [first] = cycle;
      // Each cell depends on the next, and the last on the first.
      const message =
        cycle.length === 1
          ? `Cell ${first.attributes.id} depends on itself`
          : `Dependency cycle: ${cycle
              .map((cell, i) => `${cell.attributes.id} depends on ${(cycle[i + 1] ?? first).attributes.id}`)
              .join(", ")}`;
      throw new ParserError(message, first.startLine);
    }

    return cells;
  }

  /**
   * Parse cell attributes
   */
  private parseAttributes(
    attrString: string,
    type: CellType,
    line: number
  ): CellAttributes {
    const attrs = readAttributes(attrString);

    if (!attrs.id) {
      throw new ParserError(`Cell at line ${line} missing 'id' attribute`, line);
    }
    const fault = idFault(attrs.id);
    if (fault) throw new ParserError(fault, line);

    // Parse depends array
    let depends: string[] | undefined;
    if (attrs.depends) {
      const depsStr = attrs.depends.replace(/^\[|\]$/g, "");
      depends = depsStr
        .split(",")
        .map((s) => s.trim().replace(/^["']|["']$/g, ""))
        .filter(Boolean);
    }

    const temperature = attrs.temperature ? parseFloat(attrs.temperature) : undefined;
    const maxTokensRaw = attrs.maxTokens ?? attrs.max_tokens;
    const maxTokens = maxTokensRaw ? parseInt(maxTokensRaw, 10) : undefined;

    return {
      id: attrs.id,
      type,
      depends,
      // Ore §5.3 defines `timeout` for container cells and gives it no effect
      // on an AI cell, so there it is not read, whatever it says.
      timeout: type === "ai" ? undefined : parseTimeout(attrs.timeout, attrs.id, line),
      model: attrs.model,
      temperature: Number.isFinite(temperature) ? temperature : undefined,
      maxTokens: Number.isFinite(maxTokens) ? maxTokens : undefined,
      mode: attrs.mode as "tool" | "module" | undefined,
      stdin: attrs.stdin,
      stdout: attrs.stdout as "text" | "json" | "jsonl" | undefined,
    };
  }

  /**
   * Parse existing outputs from HTML comments
   */
  parseOutputs(content: string): Map<string, CellOutput> {
    const outputs = new Map<string, CellOutput>();

    for (const { cellId, body } of findOutputBlocks(content)) {
      try {
        const parsed = this.parseOutputContent(body);
        outputs.set(cellId, {
          cellId,
          value: parsed.value,
          meta: parsed.meta,
        });
      } catch (e) {
        console.warn(`Failed to parse output for cell ${cellId}:`, e);
      }
    }

    return outputs;
  }

  /**
   * Parse ore-output callout stubs to locate persisted output files.
   */
  parseOutputStubs(content: string): Map<string, { outputPath?: string; runId?: string }> {
    const stubs = new Map<string, { outputPath?: string; runId?: string }>();
    const lines = content.split("\n");

    for (const [i, line] of lines.entries()) {
      if (!line.startsWith("> [!ore-output]")) continue;

      const cellId = line.replace("> [!ore-output]", "").trim();
      if (!cellId) continue;

      let outputPath: string | undefined;
      let runId: string | undefined;

      for (let j = i + 1; j < lines.length; j += 1) {
        const nextLine = lines[j];
        if (nextLine === undefined || !nextLine.startsWith(">")) break;

        const trimmed = stripLeading(nextLine.slice(1), " ", "\t");
        if (trimmed.startsWith("json:")) {
          const link = extractWikilink(trimmed);
          if (link) {
            outputPath = link.split("|")[0]?.trim();
          }
        } else if (trimmed.startsWith("run:")) {
          runId = trimmed.replace("run:", "").trim();
        }
      }

      stubs.set(cellId, { outputPath, runId });
    }

    return stubs;
  }

  private parseOutputContent(content: string): {
    value: unknown;
    meta: OutputMeta;
  } {
    const metaMatch = content.match(/\nmeta:\n([\s\S]*)$/);

    let valueStr: string;
    let metaStr: string | undefined;

    if (metaMatch) {
      valueStr = content.slice(0, metaMatch.index).trim();
      metaStr = metaMatch[1];
    } else {
      valueStr = content.trim();
    }

    let value: unknown;
    try {
      value = JSON.parse(valueStr);
    } catch {
      value = valueStr;
    }

    let meta: OutputMeta;
    if (metaStr) {
      const metaYaml = parseOutputMeta(metaStr);
      meta = {
        status: metaYaml.status ?? "success",
        duration: parseDuration(metaYaml.duration),
        timestamp: metaYaml.timestamp ?? new Date().toISOString(),
        error: metaYaml.error,
        cache: metaYaml.cache,
      };
    } else {
      meta = {
        status: "success",
        duration: 0,
        timestamp: new Date().toISOString(),
      };
    }

    return { value, meta };
  }
}

// =============================================================================
// OUTPUT SERIALIZER
// =============================================================================

export class OutputSerializer {
  serialize(output: CellOutput): string {
    const lines: string[] = [];
    lines.push(`> [!ore-output] ${output.cellId}`);

    let viewPath: string | undefined;
    if (output.meta.outputViewPath) {
      viewPath = output.meta.outputViewPath;
    } else if (output.meta.outputPath) {
      viewPath = output.meta.outputPath.replace(/\.json$/i, ".md");
    }

    if (viewPath) {
      lines.push(`> view: [[${viewPath}]]`);
      lines.push(`> ![[${viewPath}]]`);
    }

    if (output.meta.outputPath) {
      lines.push(`> json: [[${output.meta.outputPath}]]`);
    }

    if (output.meta.runId) {
      lines.push(`> run: ${output.meta.runId}`);
    }

    lines.push(
      `> status: ${output.meta.status} | duration: ${formatDuration(
        output.meta.duration
      )} | at: ${output.meta.timestamp}`
    );

    if (output.meta.error) {
      const errorLines = output.meta.error.split(/\r?\n/);
      errorLines.forEach((line, idx) => {
        const prefix = idx === 0 ? "> error: " : "> ";
        lines.push(`${prefix}${line}`);
      });
    }

    const artifacts = output.meta.artifacts ?? extractArtifactsFromValue(output.value);
    if (artifacts?.artifactDir) {
      const dir = stripTrailing(artifacts.artifactDir, "/");
      lines.push(`> artifactDir: [[${dir}/_index.md]]`);
    }
    if (artifacts?.files?.length) {
      const links = artifacts.files.map((file) => `[[${file}]]`).join(", ");
      lines.push(`> artifacts: ${links}`);
    }

    return lines.join("\n");
  }

  updateWorkflowOutput(content: string, output: CellOutput): string {
    const outputComment = this.serialize(output);

    const existingRegex = new RegExp(
      `\\n*<!--\\s*ore:output:${escapeRegex(output.cellId)}\\n[\\s\\S]*?-->\\n*`,
      "g"
    );

    const stubRegex = new RegExp(
      `\\n*\\s*> \\[!ore-output\\]\\s*${escapeRegex(output.cellId)}\\n(?:>.*\\n?)*\\n*`,
      "g"
    );

    let nextContent = content.replace(existingRegex, "");
    nextContent = nextContent.replace(stubRegex, "");

    // The cell is found by its parsed id. A pattern over the fence line took
    // any id that starts with this one (`fetch` matched `id=fetch-summary`)
    // and an `id=` inside another attribute, and put the output under that
    // cell instead.
    const blockEnd = findCellBlockEnd(nextContent, output.cellId);
    if (blockEnd !== undefined) {
      // Blank lines after the block are replaced by the callout's own spacing:
      // one blank line before what follows, since a line right after a callout
      // continues it in Markdown (#212), and one newline if the note ends there.
      const blankLines = /^(?:\n[ \t]*)*/.exec(nextContent.slice(blockEnd))?.[0] ?? "";
      const before = nextContent.slice(0, blockEnd);
      const after = nextContent.slice(blockEnd + blankLines.length);
      return `${before}\n\n${outputComment}${after === "" ? "\n" : "\n\n"}${after}`;
    }

    return nextContent.replace(/\n*$/, "") + "\n\n" + outputComment + "\n";
  }
}

// =============================================================================
// TEMPLATE INTERPOLATION
// =============================================================================

export class TemplateInterpolator {
  interpolate(content: string, outputs: Map<string, CellOutput>): string {
    return content.replace(
      /\{\{([\w-]+)\}\}/g,
      (match, cellId: string) => outputText(outputs, cellId) ?? match
    );
  }

  /**
   * Resolve `{{cellId}}` and `{{note:path}}` in a single pass over the cell's
   * own template. Inserted text — an output or a note — is never scanned
   * again, so text that merely contains the placeholder syntax (a fetched web
   * page, say) cannot pull a note into the prompt (#67).
   *
   * A failed `readNote` rejects: sending the literal placeholder to a paid API
   * and reporting success hides a moved note or a denied permission.
   */
  async interpolateAsync(
    content: string,
    outputs: Map<string, CellOutput>,
    readNote: (path: string) => Promise<string>
  ): Promise<string> {
    // `[^{}]`, not `[^}]`: a path cannot run into the next `{{`, so each match
    // attempt stops at the next brace and the scan stays linear
    // (js/polynomial-redos).
    const pattern = /\{\{note:([^{}]+)\}\}|\{\{([\w-]+)\}\}/g;

    const notes = new Map<string, string>();
    for (const match of content.matchAll(pattern)) {
      const notePath = match[1];
      if (notePath !== undefined && !notes.has(notePath)) {
        notes.set(notePath, await readNote(notePath));
      }
    }

    // Function form: a `$&` in a note or output is text, not a pattern.
    return content.replace(
      pattern,
      (match, notePath: string | undefined, cellId: string | undefined) =>
        notePath !== undefined
          ? (notes.get(notePath) as string)
          : (outputText(outputs, cellId as string) ?? match)
    );
  }
}

function outputText(
  outputs: Map<string, CellOutput>,
  cellId: string
): string | undefined {
  const output = outputs.get(cellId);
  if (!output) return undefined;
  return typeof output.value === "string"
    ? output.value
    : JSON.stringify(output.value, null, 2);
}

// =============================================================================
// ERRORS & HELPERS
// =============================================================================

export class ParserError extends Error {
  constructor(message: string, public readonly line: number) {
    super(`Parse error at line ${line}: ${message}`);
    this.name = "ParserError";
  }
}

/**
 * The first dependency cycle among `cells`, or undefined when there is none.
 *
 * The cells are those of the cycle only, each depending on the next and the
 * last on the first, starting with the one that comes first in the note. A
 * cell that depends on itself is a cycle of one. Every `depends` entry must
 * name a cell in `cells`.
 */
function findDependencyCycle(cells: Cell[]): [Cell, ...Cell[]] | undefined {
  const byId = new Map(cells.map((cell) => [cell.attributes.id, cell]));
  // Absent: not visited. "open": on the path being walked. "done": everything
  // reachable from it has been walked without finding a cycle.
  const state = new Map<string, "open" | "done">();

  // Walked with an explicit path rather than by recursion: a note is input,
  // and a chain of a few thousand cells must not end in a stack overflow.
  for (const root of cells) {
    if (state.has(root.attributes.id)) continue;

    const path: Array<{ cell: Cell; nextDep: number }> = [{ cell: root, nextDep: 0 }];
    state.set(root.attributes.id, "open");

    for (let top = path.at(-1); top; top = path.at(-1)) {
      const depId = (top.cell.attributes.depends ?? [])[top.nextDep];

      if (depId === undefined) {
        state.set(top.cell.attributes.id, "done");
        path.pop();
        continue;
      }
      top.nextDep += 1;

      const dep = byId.get(depId);
      if (!dep) continue;

      const seen = state.get(depId);
      if (seen === "open") {
        // `dep` is on the path (it is open), so the cycle starts there and
        // holds at least `dep` itself.
        const found = path.slice(path.findIndex((entry) => entry.cell === dep)).map((entry) => entry.cell);
        // Rotate so the report starts at the cycle's first cell in the note.
        const earliest = found.reduce((best, candidate) => (candidate.startLine < best.startLine ? candidate : best), dep);
        const start = found.indexOf(earliest);
        return [earliest, ...found.slice(start + 1), ...found.slice(0, start)];
      }
      if (seen === undefined) {
        state.set(depId, "open");
        path.push({ cell: dep, nextDep: 0 });
      }
    }
  }
  return undefined;
}

/**
 * A cell's `timeout` attribute, in seconds (Ore §5.3).
 *
 * Only a decimal number above zero and up to a day is a timeout. `abc` (NaN),
 * `0` and `-5` each left the container running without a limit; `parseInt`
 * also read `0.5` as 0 and `2m` as two seconds; and a limit too large for the
 * timer was the opposite of long: the cell was killed at once (#222).
 * Refusing them says so before any cell runs, where a fallback would hide
 * that the author's limit is not in force.
 */
function parseTimeout(
  raw: string | undefined,
  cellId: string,
  line: number
): number | undefined {
  if (raw === undefined) return undefined;
  const seconds = /^\d+(\.\d+)?$/.test(raw) ? Number(raw) : NaN;
  if (!isTimeoutSeconds(seconds)) {
    throw new ParserError(
      `Cell ${cellId} has an invalid timeout "${raw}": expected ${TIMEOUT_RULE}`,
      line
    );
  }
  return seconds;
}

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * The `meta:` block of a written-back output. It sits in the note, so a
 * hand-edited block is checked before its values are used; keys it does not
 * name are ignored.
 */
const RawOutputMetaSchema = z.object({
  status: z.enum(["success", "error", "timeout", "cancelled"]).optional(),
  duration: z.union([z.string(), z.number()]).optional(),
  timestamp: z.string().optional(),
  error: z.string().optional(),
  cache: z.enum(["hit", "miss"]).optional(),
});

function parseOutputMeta(metaStr: string): z.infer<typeof RawOutputMetaSchema> {
  // A block of blank lines parses to null: no meta, rather than a crash.
  const result = RawOutputMetaSchema.safeParse(parseYaml(metaStr) ?? {});
  if (!result.success) {
    const issues = result.error.issues.map(
      (issue) => `${issue.path.join(".") || "meta"}: ${issue.message}`
    );
    throw new Error(`Invalid meta block (${issues.join("; ")})`);
  }
  return result.data;
}

function parseDuration(str: string | number | undefined): number {
  if (typeof str === "number") return str;
  if (!str) return 0;

  const match = str.match(/^([\d.]+)(ms|s|m)?$/);
  if (!match) return 0;

  const value = parseFloat(captured(match, 1));
  const unit = match[2] ?? "ms";

  switch (unit) {
    case "s":
      return value * 1000;
    case "m":
      return value * 60 * 1000;
    default:
      return value;
  }
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(2)}s`;
}

function extractArtifactsFromValue(
  value: unknown
):
  | { artifactDir?: string; files?: string[] }
  | undefined {
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  const artifactDir =
    typeof record.artifactDir === "string" ? record.artifactDir : undefined;
  const files = Array.isArray(record.files)
    ? record.files.filter((file) => typeof file === "string")
    : undefined;
  if (!artifactDir && !files?.length) return undefined;
  return { artifactDir, files };
}

// =============================================================================
// EXPORTS
// =============================================================================

export const parser = new WorkflowParser();
export const serializer = new OutputSerializer();
export const interpolator = new TemplateInterpolator();
