/**
 * The `vaultore` command line to a handler and an exit code (#333).
 *
 * Kept apart from cli.ts, which runs main() on import, so that which handler a
 * command line reaches, and with which arguments, can be tested: #330's
 * dispatch read the note from the wrong argument while the handler itself was
 * right.
 */

import { flagNotFor, parseArgs, slotFrom } from "./args";
import type { ParsedArgs } from "./args";

type Handler = (args: ParsedArgs) => Promise<number>;

/**
 * One handler per command, named as typed ("run", "schedules approve"). Each
 * gets the arguments after the command's own words. A catch-up and a
 * dismissal also get the slot their second argument names, if any.
 */
export interface Handlers {
	run: Handler;
	list: Handler;
	agent: Handler;
	"schedules list": Handler;
	"schedules approve": Handler;
	"schedules revoke": Handler;
	"schedules export": Handler;
	"schedules log": Handler;
	"schedules catch-up": (args: ParsedArgs, slot: Date | undefined) => Promise<number>;
	"schedules dismiss": (args: ParsedArgs, slot: Date | undefined) => Promise<number>;
	"schedules late-after": Handler;
	"permissions forget": Handler;
	"permissions share": Handler;
}

export interface DispatchIO {
	out(text: string): void;
	err(text: string): void;
	/** The full usage text, as `--help` prints it. */
	usage(): string;
	version: string;
}

/** The usage lines of one command ("run", "schedules approve"), for a usage error that concerns only it. */
export function usageOf(usage: string, command: string): string {
	const lines = usage
		.split("\n")
		.filter((line) => line.startsWith(`  vaultore ${command} `) || line === `  vaultore ${command}`);
	return `Usage:\n${lines.join("\n")}\n\nRun 'vaultore --help' for what each option does.\n`;
}

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Runs the command `argv` names and returns its exit code; 2 for a usage error. */
export async function dispatch(argv: string[], handlers: Handlers, io: DispatchIO): Promise<number> {
	let args: ParsedArgs;
	try {
		args = parseArgs(argv);
	} catch (err) {
		io.err(`error: ${messageOf(err)}\n\n` + io.usage());
		return 2;
	}

	const command = args.positional.shift();

	if (args.flags["version"] === true) {
		io.out(`${io.version}\n`);
		return 0;
	}
	if (command === undefined || args.flags["help"] === true) {
		io.out(io.usage());
		return command === undefined && args.flags["help"] !== true ? 2 : 0;
	}

	// A flag the command does not take is refused, not ignored (#324).
	const grouped = command === "schedules" || command === "permissions";
	const commandName = grouped && args.positional[0] !== undefined ? `${command} ${args.positional[0]}` : command;
	const notFor = flagNotFor(commandName, args.flags);
	if (notFor !== undefined) {
		io.err(`error: ${notFor}\n\n` + usageOf(io.usage(), commandName));
		return 2;
	}

	if (!grouped) {
		if (command === "run" || command === "list" || command === "agent") return handlers[command](args);
		io.err(`error: unknown command '${command}'\n\n` + io.usage());
		return 2;
	}

	const sub = args.positional.shift();
	if (commandName === "schedules catch-up" || commandName === "schedules dismiss") {
		let slot: Date | undefined;
		try {
			slot = slotFrom(args.positional);
		} catch (err) {
			io.err(`error: ${messageOf(err)}\n\n` + io.usage());
			return 2;
		}
		return handlers[commandName](args, slot);
	}
	if (sub !== undefined && isHandled(commandName)) return handlers[commandName](args);
	io.err(`error: unknown ${command} subcommand '${sub ?? ""}'\n\n` + io.usage());
	return 2;
}

function isHandled(name: string): name is Exclude<keyof Handlers, "schedules catch-up" | "schedules dismiss"> {
	return HANDLED.has(name);
}

const HANDLED = new Set<string>([
	"schedules list",
	"schedules approve",
	"schedules revoke",
	"schedules export",
	"schedules log",
	"schedules late-after",
	"permissions forget",
	"permissions share",
]);
