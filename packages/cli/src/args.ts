/**
 * Argument parsing and vault-path resolution for the `vaultore` command.
 *
 * Kept separate from cli.ts so it can be unit tested — cli.ts runs main() on
 * import and cannot be loaded from a test.
 */

import { isAbsolute, relative, resolve, sep } from "node:path";

export interface ParsedArgs {
	positional: string[];
	flags: Record<string, string | boolean>;
}

/**
 * Flags that consume the following argument as their value — without this list
 * `--yes workflow.md` swallows the workflow path, and a value flag missing from
 * it loses its value to the positionals.
 */
const VALUE_FLAGS = new Set(["vault", "config-dir", "owner", "allow", "deny", "cell", "rescan", "out", "keep-days"]);

/** Flags that were removed, and what to do instead. */
const REMOVED_FLAGS: Record<string, string> = {
	"state-dir":
		"--state-dir was removed: the schedule approvals are in ~/.config/vaultore/schedules.json, which Obsidian reads too; " +
		"run the agent as the account whose approvals it should use",
};

/** Flags that take no value. */
const BOOLEAN_FLAGS = new Set(["skip-deps", "yes", "quiet", "help", "version"]);

/**
 * A flag in neither list is a usage error: read as a boolean nothing looks at,
 * a mistyped `--yes` or `--quiet` would do nothing and say nothing.
 */
function requireKnown(name: string): void {
	const removed = REMOVED_FLAGS[name];
	if (removed !== undefined) throw new Error(removed);
	if (!VALUE_FLAGS.has(name) && !BOOLEAN_FLAGS.has(name)) {
		throw new Error(`unknown option --${name}`);
	}
}

export function parseArgs(argv: string[]): ParsedArgs {
	const positional: string[] = [];
	const flags: Record<string, string | boolean> = {};

	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === undefined) continue;

		if (arg === "--") {
			positional.push(...argv.slice(i + 1).filter((a): a is string => a !== undefined));
			break;
		}

		if (!arg.startsWith("--")) {
			positional.push(arg);
			continue;
		}

		const body = arg.slice(2);
		const eq = body.indexOf("=");
		if (eq !== -1) {
			requireKnown(body.slice(0, eq));
			flags[body.slice(0, eq)] = body.slice(eq + 1);
			continue;
		}

		requireKnown(body);
		if (!VALUE_FLAGS.has(body)) {
			flags[body] = true;
			continue;
		}

		const next = argv[i + 1];
		if (next === undefined || next.startsWith("--")) {
			throw new Error(`--${body} requires a value`);
		}
		flags[body] = next;
		i += 1;
	}

	return { positional, flags };
}

/**
 * The flags each command takes, keyed by the command as typed ("run",
 * "schedules approve"). parseArgs accepts any known flag; a flag the command
 * does not take is refused by flagNotFor rather than ignored (#324). Some
 * commands list a flag only to answer it with their own error: agent --yes,
 * and --cell and --yes on a catch-up.
 */
export const COMMAND_FLAGS: Readonly<Record<string, readonly string[]>> = {
	run: ["vault", "config-dir", "cell", "skip-deps", "yes", "quiet"],
	list: ["vault", "config-dir"],
	agent: ["vault", "config-dir", "rescan", "keep-days", "quiet", "yes"],
	"schedules list": ["vault", "config-dir"],
	"schedules approve": ["vault", "config-dir", "owner", "allow", "deny"],
	"schedules revoke": ["vault"],
	"schedules export": ["vault", "config-dir", "out"],
	"schedules log": ["vault"],
	"schedules catch-up": ["vault", "config-dir", "quiet", "cell", "yes"],
	"schedules dismiss": ["vault"],
	"schedules late-after": [],
	"permissions forget": ["vault"],
	"permissions share": [],
};

/** Flags every command takes. */
const GLOBAL_FLAGS = new Set(["help", "version"]);

/**
 * The error for the first flag `command` does not take, or undefined when it
 * takes them all. An unknown command is left to the dispatch, which names it.
 */
export function flagNotFor(command: string, flags: Record<string, string | boolean>): string | undefined {
	const taken = COMMAND_FLAGS[command];
	if (taken === undefined) return undefined;
	const other = Object.keys(flags).find((name) => !GLOBAL_FLAGS.has(name) && !taken.includes(name));
	return other === undefined ? undefined : `--${other} is not an option of 'vaultore ${command}'`;
}

export const DEFAULT_RESCAN_SECONDS = 300;

/**
 * Days of scheduled-run history the agent keeps, `--keep-days`: a whole
 * number from 0 (history off; a slot is still kept for a day) to 30, the most
 * the record keeps (#255). Default 30. Anything else is a usage error.
 */
export function keepDaysFrom(flags: Record<string, string | boolean>, max = 30): number {
	const flag = flags["keep-days"];
	if (flag === undefined) return max;
	const days = typeof flag === "string" && /^\d+$/.test(flag.trim()) ? Number(flag) : Number.NaN;
	if (!Number.isInteger(days) || days > max) {
		throw new Error(`--keep-days must be a whole number of days from 0 to ${max}, got '${String(flag)}'`);
	}
	return days;
}

/**
 * Longest interval setInterval honours: Node clamps anything above 2^31-1 ms
 * to 1 ms, which would rescan back to back.
 */
const MAX_RESCAN_SECONDS = Math.floor((2 ** 31 - 1) / 1000);

/**
 * The agent's rescan interval in seconds. A value that is not a positive
 * number of seconds is a usage error: it used to become 300 silently (NaN)
 * or reach setInterval as is (negative), which fires back to back.
 */
export function rescanSecondsFrom(flags: Record<string, string | boolean>): number {
	const flag = flags["rescan"];
	if (flag === undefined) return DEFAULT_RESCAN_SECONDS;
	const seconds = typeof flag === "string" && flag.trim() !== "" ? Number(flag) : Number.NaN;
	if (!Number.isFinite(seconds) || seconds <= 0 || seconds > MAX_RESCAN_SECONDS) {
		throw new Error(
			`--rescan must be a positive number of seconds up to ${MAX_RESCAN_SECONDS}, got '${String(flag)}'`
		);
	}
	return seconds;
}

export function hasExplicitVault(flags: Record<string, string | boolean>): boolean {
	return typeof flags["vault"] === "string";
}

export function vaultRootFrom(flags: Record<string, string | boolean>): string {
	const flag = flags["vault"];
	return resolve(typeof flag === "string" ? flag : process.cwd());
}

/** The vault's config folder from --config-dir, when given. */
export function configDirFrom(flags: Record<string, string | boolean>): string | undefined {
	const flag = flags["config-dir"];
	return typeof flag === "string" ? flag : undefined;
}

/**
 * Resolve a workflow argument to a vault-relative path.
 *
 * A relative argument is resolved against the vault root when --vault was given
 * explicitly, and against the current directory otherwise. Without that, the
 * documented `vaultore run Workflows/digest.md --vault ~/notes` form fails from
 * any directory other than the vault root itself.
 */
export function toVaultRelative(
	vaultRoot: string,
	workflowArg: string,
	options: { vaultExplicit?: boolean } = {}
): string {
	const base = options.vaultExplicit === true ? vaultRoot : process.cwd();
	const abs = isAbsolute(workflowArg) ? workflowArg : resolve(base, workflowArg);
	const rel = relative(vaultRoot, abs);

	if (rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel)) {
		throw new Error(`Workflow ${workflowArg} resolves to ${abs}, which is outside the vault ${vaultRoot}`);
	}

	return rel.split(sep).join("/");
}

/**
 * The slot a catch-up or a dismissal names: its second argument, the first
 * slot of a missed run as `vaultore schedules log` prints it. Undefined when
 * none is given. Anything that is not such a time, or a third argument, is a
 * usage error (#269).
 */
export function slotFrom(positional: string[]): Date | undefined {
	if (positional.length > 2) throw new Error("name one note and at most one slot");
	const raw = positional[1];
	if (raw === undefined) return undefined;
	const slot = new Date(raw);
	if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(raw) || Number.isNaN(slot.getTime())) {
		throw new Error(`'${raw}' is not a slot; give it as schedules log prints it, such as 2026-11-24T10:15:00.000Z`);
	}
	return slot;
}

