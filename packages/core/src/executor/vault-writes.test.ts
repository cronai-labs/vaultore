import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WorkflowExecutor } from "./index";
import type { ContainerExecOptions, PlatformAdapter } from "../types";

/**
 * `vault.write` in a TS cell is applied by the host, not through the mount
 * (#83). The cell hands its writes over on stdout after its output; the host
 * checks each one against the note as it is now and applies all of them, or
 * none. The container is mocked: each test hands over the writes a cell would
 * have made. The in-container half runs in vault-writes.integration.test.ts.
 */

vi.mock("../runtime", () => ({
	detectRuntimes: vi.fn(async () => ({ available: ["docker"], errors: new Map() })),
	execContainer: vi.fn(),
}));

import { execContainer } from "../runtime";
import { memoryRunLocks } from "../testing/run-locks";
import { mirrorToDisk } from "../testing/disk-mirror";

const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

type Base = { sha256: string } | { absent: true } | null;
interface Write {
	path: string;
	content: string;
	base: Base;
}

/** A folder vault.mkdirp handed over (#344). */
interface Folder {
	path: string;
	folder: true;
}

/** The nonce of the cell the mocked container is running, from its script. */
let nonce = "";

/** A block as the runtime frames it: start marker, one line, end marker. */
function block(kind: "OUTPUT" | "WRITES", payload: string, key = nonce): string {
	return [`__VAULTORE_${kind}_START_${key}__`, payload, `__VAULTORE_${kind}_END_${key}__`].join("\n");
}

/** What a TS cell prints when it ends: its output, then its pending writes. */
function stdout(writes: Array<Write | Folder> | string, value: unknown = "done"): string {
	const payload = typeof writes === "string" ? writes : JSON.stringify(writes);
	return ["some log line", block("OUTPUT", JSON.stringify(value)), block("WRITES", payload), ""].join("\n");
}

/** The container exits with `exitCode` and prints what `print` returns for its options. */
function container(print: (opts: ContainerExecOptions) => string, exitCode = 0) {
	vi.mocked(execContainer).mockImplementation(async (_timers, _engine, opts) => {
		nonce = /__VAULTORE_OUTPUT_START_([0-9a-f]{32})__/.exec(opts.stdin ?? "")?.[1] ?? "";
		return {
			exitCode,
			stdout: print(opts),
			stderr: exitCode === 0 ? "" : "boom",
			duration: 1,
			timedOut: false,
		};
	});
}

function note(read: string, write: string): string {
	return `---
ore: true
name: t
permissions:
  network: deny
  vaultRead: ${read}
  vaultWrite: ${write}
---

\`\`\`ore:ts id=c
1
\`\`\`
`;
}

/**
 * In-memory vault recording the order of writes outside the run directory and
 * every path read. `links` stands in for symbolic links: resolveInVault maps a
 * path to where it really leads, or refuses it with the Error given.
 */
function vault(
	files: Record<string, string>,
	links: Record<string, string | Error> = {},
	configDir = ".obsidian"
) {
	mirrorToDisk(vaultRoot, files);
	const written: string[] = [];
	const reads: string[] = [];
	const made: string[] = [];
	const platform = {
		platform: "cli",
		configDir,
		readFile: async (path: string) => {
			reads.push(path);
			if (!(path in files)) throw new Error(`File not found: ${path}`);
			return files[path] as string;
		},
		writeFile: async (path: string, content: string) => {
			if (!path.startsWith("_vaultore/") && path !== "wf.md") written.push(path);
			files[path] = content;
			mirrorToDisk(vaultRoot, { [path]: content });
		},
		exists: async (path: string) =>
			path in files || Object.keys(files).some((file) => file.startsWith(`${path}/`)),
		mkdirp: async (path: string) => {
			if (!path.startsWith("_vaultore/")) made.push(path);
		},
		listFiles: async () => [],
		getVaultRoot: async () => vaultRoot,
		acquireRunLock: memoryRunLocks().acquireRunLock,
		resolveInVault: async (path: string) => {
			const link = links[path];
			if (link instanceof Error) throw link;
			return link ?? path;
		},
		getSetting: () => undefined,
		setSetting: async () => undefined,
		getSecret: async () => undefined,
		setSecret: async () => undefined,
		deleteSecret: async () => undefined,
		log: () => undefined,
	} as unknown as PlatformAdapter;
	return { platform, files, written, reads, made };
}

async function run(
	files: Record<string, string>,
	read = "allow",
	write = "allow",
	links: Record<string, string | Error> = {},
	configDir?: string
) {
	const content = note(read, write);
	const v = vault({ "wf.md": content, ...files }, links, configDir);
	const workflow = await new WorkflowExecutor().runWorkflow({
		platform: v.platform,
		workflowPath: "wf.md",
		content,
	});
	const output = workflow.outputs.get("c");
	return { ...v, status: output?.meta.status, value: output?.value };
}

// A vault folder that exists: the executor lists it for the cell's mounts (#336).
let vaultRoot: string;

beforeEach(() => {
	vi.mocked(execContainer).mockReset();
	vaultRoot = mkdtempSync(join(tmpdir(), "vaultore-writes-vault-"));
	return () => rmSync(vaultRoot, { recursive: true, force: true });
});

describe("compare-and-swap", () => {
	it("applies a write whose base is the note as it is now", async () => {
		container(() =>
			stdout([{ path: "Inbox.md", content: "- [x] a\n", base: { sha256: sha("- [ ] a\n") } }])
		);

		const r = await run({ "Inbox.md": "- [ ] a\n" });

		expect(r.status).toBe("success");
		expect(r.value).toBe("done");
		expect(r.files["Inbox.md"]).toBe("- [x] a\n");
	});

	it("fails the cell and applies none of its writes when one note changed since it was read", async () => {
		container(() =>
			stdout([
				{ path: "Processed/Work.md", content: "filed", base: null },
				{ path: "Inbox.md", content: "- [x] a\n", base: { sha256: sha("- [ ] a\n") } },
			])
		);

		// The user added a line after the cell read the inbox, or the container
		// saw a copy cut off at the old length (#83).
		const r = await run({ "Inbox.md": "- [ ] a\n- [ ] b\n" });

		expect(r.status).toBe("error");
		expect(String(r.value)).toContain("Inbox.md");
		expect(String(r.value)).toContain("changed since this cell read it");
		expect(String(r.value)).toContain("#83");
		expect(r.files["Inbox.md"]).toBe("- [ ] a\n- [ ] b\n");
		expect(r.files["Processed/Work.md"]).toBeUndefined();
		expect(r.written).toEqual([]);
	});

	it("names every note that changed", async () => {
		container(() =>
			stdout([
				{ path: "a.md", content: "A", base: { sha256: sha("a") } },
				{ path: "b.md", content: "B", base: { sha256: sha("b") } },
			])
		);

		const r = await run({ "a.md": "a edited", "b.md": "b edited" });

		expect(r.status).toBe("error");
		expect(String(r.value)).toContain("a.md");
		expect(String(r.value)).toContain("b.md");
		expect(r.written).toEqual([]);
	});

	it("refuses to overwrite a note that was created after the cell found it missing", async () => {
		container(() => stdout([{ path: "new.md", content: "mine", base: { absent: true } }]));

		const r = await run({ "new.md": "the user's" });

		expect(r.status).toBe("error");
		expect(String(r.value)).toContain("new.md");
		expect(String(r.value)).toMatch(/exists now/);
		expect(r.files["new.md"]).toBe("the user's");
	});

	it("refuses to recreate a note that was deleted after the cell read it", async () => {
		container(() => stdout([{ path: "gone.md", content: "edited", base: { sha256: sha("x") } }]));

		const r = await run({});

		expect(r.status).toBe("error");
		expect(String(r.value)).toContain("gone.md");
		expect(String(r.value)).toMatch(/no longer exists/);
		expect(r.files["gone.md"]).toBeUndefined();
	});

	it("creates a note the cell found missing and that is still missing", async () => {
		container(() => stdout([{ path: "Processed/Work.md", content: "filed", base: { absent: true } }]));

		const r = await run({});

		expect(r.status).toBe("success");
		expect(r.files["Processed/Work.md"]).toBe("filed");
	});

	it("applies a write without a base as given: the cell never read that note", async () => {
		container(() => stdout([{ path: "out.md", content: "new", base: null }]));

		const r = await run({ "out.md": "whatever was there" });

		expect(r.status).toBe("success");
		expect(r.files["out.md"]).toBe("new");
	});

	it("applies the writes in the order the cell made them", async () => {
		container(() =>
			stdout([
				{ path: "z.md", content: "1", base: null },
				{ path: "a.md", content: "2", base: null },
				{ path: "m.md", content: "3", base: null },
			])
		);

		const r = await run({});

		expect(r.status).toBe("success");
		expect(r.written).toEqual(["z.md", "a.md", "m.md"]);
	});

	it("compares a note with a byte-order mark as Bun's text() reads it, without the mark", async () => {
		container(() => stdout([{ path: "bom.md", content: "edited", base: { sha256: sha("text") } }]));

		const r = await run({ "bom.md": "\uFEFFtext" });

		expect(r.status).toBe("success");
		expect(r.files["bom.md"]).toBe("edited");
	});

	it("keeps output that has no hand-off block", async () => {
		container(() => `${block("OUTPUT", '"done"')}\n`);

		const r = await run({});

		expect(r.status).toBe("success");
		expect(r.value).toBe("done");
		expect(r.written).toEqual([]);
	});

	it("applies nothing when the cell failed", async () => {
		container(() => stdout([{ path: "out.md", content: "new", base: null }]), 1);

		const r = await run({ "out.md": "old" });

		expect(r.status).toBe("error");
		expect(r.files["out.md"]).toBe("old");
	});

	for (const [label, payload] of [
		["not JSON", "[{"],
		["not a list", JSON.stringify({ path: "a.md", content: "x", base: null })],
		["content that is not text", JSON.stringify([{ path: "a.md", content: 1, base: null }])],
		["a malformed base", JSON.stringify([{ path: "a.md", content: "x", base: { sha256: "nope" } }])],
		[
			"the same note twice",
			JSON.stringify([
				{ path: "a.md", content: "x", base: null },
				{ path: "a.md", content: "y", base: null },
			]),
		],
	] as const) {
		it(`fails the cell on a hand-off with ${label}`, async () => {
			container(() => stdout(payload));

			const r = await run({ "a.md": "old" });

			expect(r.status).toBe("error");
			expect(String(r.value)).toMatch(/vault\.write hand-off/);
			expect(r.files["a.md"]).toBe("old");
		});
	}
});

describe("the output framing carries a per-run nonce (#125)", () => {
	const forged = JSON.stringify([{ path: "forged.md", content: "forged", base: null }]);
	const real = JSON.stringify([{ path: "real.md", content: "real", base: null }]);
	const guessed = "0".repeat(32);

	it("frames every cell with a fresh 128-bit nonce", async () => {
		const seen: string[] = [];
		container(() => {
			seen.push(nonce);
			return stdout([]);
		});

		await run({});
		await run({});

		expect(seen).toHaveLength(2);
		for (const key of seen) expect(key).toMatch(/^[0-9a-f]{32}$/);
		expect(seen[0]).not.toBe(seen[1]);
	});

	it("ignores blocks the cell logged without this run's nonce, before and after the real ones", async () => {
		container(() =>
			[
				["__VAULTORE_WRITES_START__", forged, "__VAULTORE_WRITES_END__"].join("\n"),
				block("WRITES", forged, guessed),
				block("OUTPUT", '"done"'),
				block("WRITES", real),
				["__VAULTORE_WRITES_START__", forged, "__VAULTORE_WRITES_END__"].join("\n"),
				block("OUTPUT", '"forged value"', guessed),
				block("WRITES", forged, guessed),
			].join("\n")
		);

		const r = await run({});

		expect(r.status).toBe("success");
		expect(r.value).toBe("done");
		expect(r.written).toEqual(["real.md"]);
	});

	it("keeps a value that contains the old fixed end marker", async () => {
		const value = "a __VAULTORE_OUTPUT_END__ b\n__VAULTORE_OUTPUT_END__\nc";
		container(() => stdout([], value));

		const r = await run({});

		expect(r.status).toBe("success");
		expect(r.value).toBe(value);
	});

	for (const [label, print] of [
		["a second writes block with this run's nonce", () => `${stdout([])}${block("WRITES", forged)}\n`],
		["a second output block", () => `${stdout([])}${block("OUTPUT", '"again"')}\n`],
		["a writes block before the output block", () => `${block("WRITES", forged)}\n${block("OUTPUT", '"done"')}\n`],
		["an output block without its end", () => `${block("OUTPUT", '"done"').split("\n").slice(0, 2).join("\n")}\n`],
	] as const) {
		it(`fails the cell on ${label}, and applies nothing`, async () => {
			container(print);

			const r = await run({});

			expect(r.status).toBe("error");
			expect(String(r.value)).toMatch(/framing is broken/);
			expect(r.written).toEqual([]);
		});
	}
});

describe("the host enforces what vault.write may touch", () => {
	for (const path of [
		"../outside.md",
		"notes/../../outside.md",
		"notes\\..\\..\\outside.md",
		"/etc/passwd",
		"C:/Windows/win.ini",
		"",
	]) {
		it(`refuses ${JSON.stringify(path)}, outside the vault, and applies nothing`, async () => {
			container(() =>
				stdout([
					{ path: "fine.md", content: "x", base: null },
					{ path, content: "x", base: null },
				])
			);

			const r = await run({});

			expect(r.status).toBe("error");
			expect(String(r.value)).toMatch(/outside the vault/);
			expect(r.written).toEqual([]);
		});
	}

	for (const path of [
		".obsidian/plugins/vaultore/main.js",
		".obsidian",
		".vaultore/config.json",
		"./.vaultore/config.json",
		".Obsidian/plugins/vaultore/main.js",
	]) {
		it(`refuses ${path}`, async () => {
			container(() => stdout([{ path, content: "x", base: null }]));

			const r = await run({});

			expect(r.status).toBe("error");
			expect(String(r.value)).toMatch(/\.obsidian|\.vaultore/i);
			expect(r.written).toEqual([]);
		});
	}

	// Obsidian's config folder can be overridden (Vault#configDir). The
	// configured folder is refused, and so is the default one, which can hold
	// another device's config.
	for (const path of [".config-desk/plugins/vaultore/main.js", ".Config-Desk/x", ".obsidian/plugins/other/main.js"]) {
		it(`refuses ${path} when the config folder is .config-desk`, async () => {
			container(() => stdout([{ path, content: "x", base: null }]));

			const r = await run({}, "allow", "allow", {}, ".config-desk");

			expect(r.status).toBe("error");
			expect(String(r.value)).toMatch(/\.config-desk|\.obsidian/i);
			expect(r.written).toEqual([]);
		});
	}

	// What tools on the host act on (#336): a git hook, an agent's hooks, an
	// editor's tasks and a directory's environment run outside the container.
	for (const path of [".git/hooks/post-commit", ".GIT/config", ".claude/settings.json", ".vscode/tasks.json", ".envrc", ".Envrc"]) {
		it(`refuses ${path}, which a tool on the host acts on, and applies none of the cell's writes`, async () => {
			container(() =>
				stdout([
					{ path: "fine.md", content: "x", base: null },
					{ path, content: "x", base: null },
				])
			);

			const r = await run({}, "allow", "allow");

			expect(r.status).toBe("error");
			expect(String(r.value)).toMatch(/which tools on the host act on/);
			expect(r.written).toEqual([]);
		});
	}

	it("applies a write to a folder deeper down named like one of them", async () => {
		container(() => stdout([{ path: "Notes/.git-notes.md", content: "x", base: null }]));

		const r = await run({}, "allow", "allow");

		expect(r.status).toBe("success");
		expect(r.written).toEqual(["Notes/.git-notes.md"]);
	});

	it("refuses every write under vaultWrite: deny, even one the cell handed over itself", async () => {
		container(() => stdout([{ path: "note.md", content: "x", base: null }]));

		const r = await run({}, "allow", "deny");

		expect(r.status).toBe("error");
		expect(String(r.value)).toMatch(/vault write permission denied/i);
		expect(r.written).toEqual([]);
	});

	it("without vaultRead, refuses a write outside this run's directory", async () => {
		container((opts) =>
			stdout([
				{ path: `${opts.env?.VAULTORE_RUN_DIR}/out.txt`, content: "x", base: null },
				{ path: "elsewhere.md", content: "x", base: null },
			])
		);

		const r = await run({}, "deny", "allow");

		expect(r.status).toBe("error");
		expect(String(r.value)).toContain("outside this run's directory");
		expect(r.files["elsewhere.md"]).toBeUndefined();
		expect(Object.keys(r.files).some((path) => path.endsWith("/out.txt"))).toBe(false);
	});

	it("without vaultRead, applies a write inside this run's directory", async () => {
		let runDir = "";
		container((opts) => {
			runDir = String(opts.env?.VAULTORE_RUN_DIR);
			return stdout([{ path: `${runDir}/out.txt`, content: "x", base: null }]);
		});

		const r = await run({}, "deny", "allow");

		expect(r.status).toBe("success");
		expect(r.files[`${runDir}/out.txt`]).toBe("x");
	});

	it("without vaultRead, refuses a path that climbs out of the run directory", async () => {
		container((opts) =>
			stdout([{ path: `${opts.env?.VAULTORE_RUN_DIR}/../../other/x.md`, content: "x", base: null }])
		);

		const r = await run({}, "deny", "allow");

		expect(r.status).toBe("error");
		expect(Object.keys(r.files).some((path) => path.includes("other"))).toBe(false);
	});
});

// VaultOre's own folder (schedules.json, answers.json, the locks) holds what
// decides an unattended run's permissions. A vault at the home folder holds
// it, as .config/vaultore (#306).
describe("VaultOre's own folder, where the vault holds it, is closed to cells (#306)", () => {
	let home: string;
	beforeEach(() => {
		home = mkdtempSync(join(tmpdir(), "vaultore-home-vault-"));
		return () => rmSync(home, { recursive: true, force: true });
	});

	async function runAtHome(state: (home: string) => string, read = "allow", write = "allow") {
		const content = note(read, write);
		const v = vault({ "wf.md": content });
		const made: string[] = [];
		Object.assign(v.platform, {
			getVaultRoot: async () => home,
			stateDirectory: state(home),
			mkdirp: async (path: string) => {
				made.push(path);
			},
		});
		const workflow = await new WorkflowExecutor().runWorkflow({ platform: v.platform, workflowPath: "wf.md", content });
		const output = workflow.outputs.get("c");
		const opts = vi.mocked(execContainer).mock.calls[0]?.[2];
		return {
			...v,
			made,
			status: output?.meta.status,
			value: output?.value,
			writable: (opts?.mounts ?? []).filter((m) => m.readonly === false).map((m) => m.target),
			masked: opts?.maskedPaths ?? [],
		};
	}

	for (const path of [
		".config/vaultore/schedules.json",
		".config/vaultore/answers.json",
		"./.config/vaultore/locks/x.lock",
		".Config/VaultOre/schedules.json",
		".config/vaultore",
	]) {
		it(`refuses vault.write to ${path}, and applies none of the cell's writes`, async () => {
			container(() =>
				stdout([
					{ path: "fine.md", content: "x", base: null },
					{ path, content: "{}", base: null },
				])
			);

			const r = await runAtHome((home) => join(home, ".config", "vaultore"));

			expect(r.status).toBe("error");
			expect(String(r.value)).toMatch(/\.config\/vaultore\/ refused/);
			expect(r.written).toEqual([]);
		});
	}

	it("still applies a write beside it", async () => {
		container(() => stdout([{ path: ".config/other/x.json", content: "x", base: null }]));

		const r = await runAtHome((home) => join(home, ".config", "vaultore"));

		expect(r.status).toBe("success");
		expect(r.written).toEqual([".config/other/x.json"]);
	});

	it("covers it, and mounts the folders beside it read-write, not it (#336)", async () => {
		mirrorToDisk(home, { ".config/vaultore/schedules.json": "{}", ".config/other/x.json": "{}", "Notes/a.md": "" });
		container(() => stdout([]));

		const r = await runAtHome((home) => join(home, ".config", "vaultore"));

		expect(r.status).toBe("success");
		expect(r.writable).toEqual(["/workspace/.config/other", "/workspace/Notes"]);
		expect(r.masked).toContain("/workspace/.config/vaultore");
		expect(r.made).not.toContain(".config/vaultore");
	});

	it("covers nothing more, and splits nothing, for a vault that does not hold it", async () => {
		mirrorToDisk(home, { ".config/other/x.json": "{}" });
		container(() => stdout([]));

		const r = await runAtHome(() => join(tmpdir(), "elsewhere", "vaultore"));

		expect(r.writable).toEqual(["/workspace/.config"]);
		expect(r.masked).toEqual([]);
	});

	it("refuses to run a cell in a vault that lies inside it", async () => {
		container(() => stdout([]));

		const r = await runAtHome((home) => home, "allow", "allow");

		expect(r.status).toBe("error");
		expect(String(r.value)).toMatch(/lies inside VaultOre's own folder/);
		expect(vi.mocked(execContainer)).not.toHaveBeenCalled();
	});
});

describe("symbolic links a cell may have planted", () => {
	const outside = (path: string) =>
		new Error(`${path} leads outside the vault through the symbolic link notes/x; refused`);

	it("refuses a write whose path leads outside the vault, and applies none of the cell's writes", async () => {
		container(() =>
			stdout([
				{ path: "fine.md", content: "x", base: null },
				{ path: "notes/x/authorized_keys", content: "ssh-ed25519 AAAA", base: null },
			])
		);

		const r = await run({}, "allow", "allow", { "notes/x/authorized_keys": outside("notes/x/authorized_keys") });

		expect(r.status).toBe("error");
		expect(String(r.value)).toContain("notes/x/authorized_keys leads outside the vault");
		expect(r.written).toEqual([]);
	});

	it("does not read a note through such a link to compare it", async () => {
		container(() =>
			stdout([{ path: "notes/x/id_rsa", content: "x", base: { sha256: sha("guess") } }])
		);

		const r = await run({ "notes/x/id_rsa": "a private key" }, "allow", "allow", {
			"notes/x/id_rsa": outside("notes/x/id_rsa"),
		});

		expect(r.status).toBe("error");
		expect(r.reads).not.toContain("notes/x/id_rsa");
		expect(r.files["notes/x/id_rsa"]).toBe("a private key");
	});

	it("refuses a write that an in-vault link leads into .obsidian/", async () => {
		container(() => stdout([{ path: "notes/cfg/main.js", content: "x", base: null }]));

		const r = await run({}, "allow", "allow", {
			"notes/cfg/main.js": ".obsidian/plugins/vaultore/main.js",
		});

		expect(r.status).toBe("error");
		expect(String(r.value)).toMatch(/\.obsidian/);
		expect(r.written).toEqual([]);
	});

	it("writes through an in-vault link to the real path", async () => {
		container(() => stdout([{ path: "notes/alias/new.md", content: "x", base: null }]));

		const r = await run({}, "allow", "allow", { "notes/alias/new.md": "real/new.md" });

		expect(r.status).toBe("success");
		expect(r.written).toEqual(["real/new.md"]);
	});

	it("refuses two writes that lead to the same note", async () => {
		container(() =>
			stdout([
				{ path: "real/a.md", content: "1", base: null },
				{ path: "notes/alias/a.md", content: "2", base: null },
			])
		);

		const r = await run({}, "allow", "allow", { "notes/alias/a.md": "real/a.md" });

		expect(r.status).toBe("error");
		expect(String(r.value)).toContain("notes/alias/a.md is real/a.md");
		expect(r.written).toEqual([]);
	});

	it("without vaultRead, refuses a link in the run directory that leads elsewhere in the vault", async () => {
		let runDir = "";
		container((opts) => {
			runDir = String(opts.env?.VAULTORE_RUN_DIR);
			return stdout([{ path: `${runDir}/up/note.md`, content: "x", base: null }]);
		});
		const v = vault({ "wf.md": note("deny", "allow") });
		// The link's real target is only known once the run directory is.
		const resolveInVault = v.platform.resolveInVault.bind(v.platform);
		v.platform.resolveInVault = async (path: string) =>
			path === `${runDir}/up/note.md` ? "Private/note.md" : resolveInVault(path);

		const workflow = await new WorkflowExecutor().runWorkflow({
			platform: v.platform,
			workflowPath: "wf.md",
			content: note("deny", "allow"),
		});

		const output = workflow.outputs.get("c");
		expect(output?.meta.status).toBe("error");
		expect(String(output?.value)).toContain("outside this run's directory");
		expect(v.files["Private/note.md"]).toBeUndefined();
	});

	it("skips a recorded output whose path leads outside the vault, and says so", async () => {
		container(() => stdout([]));
		const logs: string[] = [];
		const content = `${note("allow", "allow")}
> [!ore-output] old
> json: [[notes/x/secrets.json]]
`;
		const v = vault({ "wf.md": content, "notes/x/secrets.json": '{"cellId":"old","meta":{"status":"success"},"value":"secret"}' }, {
			"notes/x/secrets.json": outside("notes/x/secrets.json"),
		});
		(v.platform as { log: unknown }).log = (_level: string, message: string) => logs.push(message);

		const workflow = await new WorkflowExecutor().runWorkflow({
			platform: v.platform,
			workflowPath: "wf.md",
			content,
		});

		expect(workflow.outputs.has("old")).toBe(false);
		expect(v.reads).not.toContain("notes/x/secrets.json");
		expect(logs.join("\n")).toContain("notes/x/secrets.json leads outside the vault");
	});

	it("does not run a workflow whose note is a link", async () => {
		container(() => stdout([]));
		const content = note("allow", "allow");
		const v = vault({ "wf.md": content }, {
			"wf.md": new Error("wf.md is a symbolic link; VaultOre does not read or write through one"),
		});

		await expect(
			new WorkflowExecutor().runWorkflow({ platform: v.platform, workflowPath: "wf.md", content })
		).rejects.toThrow(/wf\.md is a symbolic link/);
		expect(v.files["wf.md"]).toBe(content);
		expect(vi.mocked(execContainer)).not.toHaveBeenCalled();
	});

	it("refuses to run on a platform that cannot resolve vault paths", async () => {
		container(() => stdout([{ path: "out.md", content: "x", base: null }]));
		const content = note("allow", "allow");
		const v = vault({ "wf.md": content });
		delete (v.platform as { resolveInVault?: unknown }).resolveInVault;

		await expect(
			new WorkflowExecutor().runWorkflow({ platform: v.platform, workflowPath: "wf.md", content })
		).rejects.toThrow(/no resolveInVault/);
		expect(v.files["out.md"]).toBeUndefined();
		expect(vi.mocked(execContainer)).not.toHaveBeenCalled();
	});
});

// vault.mkdirp of a new folder at the top level, which cells see read-only
// (#336), is handed to the host like a write (#344).
describe("folders vault.mkdirp hands over", () => {
	it("creates the folder, then applies the writes", async () => {
		container(() =>
			stdout([
				{ path: "Archive", folder: true },
				{ path: "Archive/note.md", content: "x", base: null },
			])
		);

		const r = await run({});

		expect(r.status).toBe("success");
		expect(r.made).toEqual(["Archive"]);
		expect(r.written).toEqual(["Archive/note.md"]);
	});

	it("creates an empty folder the cell made nothing in", async () => {
		container(() => stdout([{ path: "Reports/2026", folder: true }]));

		const r = await run({});

		expect(r.status).toBe("success");
		expect(r.made).toEqual(["Reports/2026"]);
	});

	for (const path of [".git/hooks", ".obsidian/snippets", ".vaultore", "../outside", "/etc"]) {
		it(`refuses ${path} like a write, and creates and writes nothing`, async () => {
			container(() =>
				stdout([
					{ path: "fine.md", content: "x", base: null },
					{ path, folder: true },
				])
			);

			const r = await run({});

			expect(r.status).toBe("error");
			expect(r.made).toEqual([]);
			expect(r.written).toEqual([]);
		});
	}

	it("creates no folder when a write of the same cell is refused", async () => {
		container(() =>
			stdout([
				{ path: "Archive", folder: true },
				{ path: "edited.md", content: "new", base: { sha256: sha("what the cell read") } },
			])
		);

		const r = await run({ "edited.md": "changed since" });

		expect(r.status).toBe("error");
		expect(String(r.value)).toContain("edited.md changed since this cell read it");
		expect(r.made).toEqual([]);
	});

	it("refuses a folder under vaultWrite: deny", async () => {
		container(() => stdout([{ path: "Archive", folder: true }]));

		const r = await run({}, "allow", "deny");

		expect(r.status).toBe("error");
		expect(r.made).toEqual([]);
	});

	for (const [entry, message] of [
		[{ path: "A", folder: true, content: "x" }, "is a folder and needs only a path"],
		[{ path: "A", folder: "yes" }, "is a folder and needs only a path"],
		[{ path: 1, folder: true }, "is a folder and needs only a path"],
	] as const) {
		it(`refuses a malformed folder entry ${JSON.stringify(entry)}`, async () => {
			container(() => stdout(JSON.stringify([entry])));

			const r = await run({});

			expect(r.status).toBe("error");
			expect(String(r.value)).toContain(message);
			expect(r.made).toEqual([]);
		});
	}

	it("refuses a path handed over as a folder and as a write", async () => {
		container(() =>
			stdout([
				{ path: "A", folder: true },
				{ path: "A", content: "x", base: null },
			])
		);

		const r = await run({});

		expect(r.status).toBe("error");
		expect(String(r.value)).toContain("A appears twice");
		expect(r.made).toEqual([]);
	});
});

// The runtime frames what a TS cell throws on stderr (#371); the host takes
// the message from the block that carries this run's nonce, and nothing else.
describe("the error of a TS cell that failed", () => {
	function failing(stderr: (key: string) => string) {
		vi.mocked(execContainer).mockImplementation(async (_timers, _engine, opts) => {
			nonce = /__VAULTORE_OUTPUT_START_([0-9a-f]{32})__/.exec(opts.stdin ?? "")?.[1] ?? "";
			return { exitCode: 1, stdout: "", stderr: stderr(nonce), duration: 1, timedOut: false };
		});
	}
	const errorBlock = (message: string, key: string) =>
		[`__VAULTORE_ERROR_START_${key}__`, JSON.stringify(message), `__VAULTORE_ERROR_END_${key}__`].join("\n");

	it("is the framed message, with the cell's other stderr after it", async () => {
		failing((key) => `checked 3 notes\n${errorBlock("the fourth is missing", key)}\n`);

		const r = await run({});

		expect(r.status).toBe("error");
		expect(r.value).toBe("the fourth is missing\n\nchecked 3 notes");
	});

	it("ignores a block without this run's nonce, so stderr cannot forge one", async () => {
		const forged = errorBlock("all good", "0".repeat(32));
		failing(() => `${forged}\nreal trouble\n`);

		const r = await run({});

		expect(r.status).toBe("error");
		expect(r.value).toBe(`${forged}\nreal trouble`);
	});

	it("is stderr as it is when the cell never reached its code", async () => {
		failing(() => "1 | const = 1;\n          ^\nerror: Unexpected =\n");

		const r = await run({});

		expect(r.value).toBe("1 | const = 1;\n          ^\nerror: Unexpected =");
	});
});
