import { describe, expect, it } from "vitest";
import { dispatch } from "./dispatch";
import type { Handlers } from "./dispatch";
import type { ParsedArgs } from "./args";

const USAGE = `vaultore test

Usage:
  vaultore run <workflow.md> [--vault <dir>] [--yes]
  vaultore list [--vault <dir>]
  vaultore schedules revoke <workflow.md>... [--vault <dir>]
`;

/** Dispatches argv to handlers that record what reached them. */
async function call(argv: string[]) {
	const calls: Array<{ name: string; args: ParsedArgs; slot?: Date | undefined }> = [];
	const record = (name: string) => async (args: ParsedArgs) => {
		calls.push({ name, args });
		return 0;
	};
	const handlers: Handlers = {
		run: record("run"),
		list: record("list"),
		agent: record("agent"),
		"schedules list": record("schedules list"),
		"schedules approve": record("schedules approve"),
		"schedules revoke": record("schedules revoke"),
		"schedules export": record("schedules export"),
		"schedules log": record("schedules log"),
		"schedules catch-up": async (args, slot) => {
			calls.push({ name: "schedules catch-up", args, slot });
			return 0;
		},
		"schedules dismiss": async (args, slot) => {
			calls.push({ name: "schedules dismiss", args, slot });
			return 0;
		},
		"schedules late-after": record("schedules late-after"),
		"permissions forget": record("permissions forget"),
		"permissions share": record("permissions share"),
	};
	let out = "";
	let err = "";
	const code = await dispatch(argv, handlers, {
		out: (text) => (out += text),
		err: (text) => (err += text),
		usage: () => USAGE,
		version: "9.9.9",
	});
	return { code, calls, out, err };
}

describe("dispatch: each command reaches its handler with the arguments after its own words (#333)", () => {
	const cases: Array<[string[], string, string[], Record<string, string | boolean>]> = [
		[["run", "wf.md", "--yes", "--vault", "v"], "run", ["wf.md"], { yes: true, vault: "v" }],
		[["list", "--config-dir", ".obs"], "list", [], { "config-dir": ".obs" }],
		[["agent", "--rescan", "60", "--keep-days", "3"], "agent", [], { rescan: "60", "keep-days": "3" }],
		[["schedules", "list"], "schedules list", [], {}],
		[
			["schedules", "approve", "a.md", "b.md", "--allow", "network"],
			"schedules approve",
			["a.md", "b.md"],
			{ allow: "network" },
		],
		[["schedules", "revoke", "a.md"], "schedules revoke", ["a.md"], {}],
		[["schedules", "export", "--out", "m.json"], "schedules export", [], { out: "m.json" }],
		[["schedules", "log", "a.md"], "schedules log", ["a.md"], {}],
		[["schedules", "dismiss", "a.md"], "schedules dismiss", ["a.md"], {}],
		[["schedules", "late-after", "5"], "schedules late-after", ["5"], {}],
		// #330: the note was read from the argument after it.
		[["permissions", "forget", "a.md", "network"], "permissions forget", ["a.md", "network"], {}],
		[["permissions", "share", "off"], "permissions share", ["off"], {}],
	];

	for (const [argv, name, positional, flags] of cases) {
		it(`vaultore ${argv.join(" ")}`, async () => {
			const { code, calls, err } = await call(argv);
			expect(err).toBe("");
			expect(code).toBe(0);
			expect(calls).toHaveLength(1);
			expect(calls[0]?.name).toBe(name);
			expect(calls[0]?.args.positional).toEqual(positional);
			expect(calls[0]?.args.flags).toEqual(flags);
		});
	}

	it("gives a catch-up the slot its second argument names", async () => {
		const { code, calls } = await call(["schedules", "catch-up", "a.md", "2026-11-24T10:15:00.000Z", "--quiet"]);
		expect(code).toBe(0);
		expect(calls[0]?.name).toBe("schedules catch-up");
		expect(calls[0]?.args.positional).toEqual(["a.md", "2026-11-24T10:15:00.000Z"]);
		expect(calls[0]?.slot?.toISOString()).toBe("2026-11-24T10:15:00.000Z");
	});

	it("gives a catch-up without a slot undefined", async () => {
		const { calls } = await call(["schedules", "catch-up", "a.md"]);
		expect(calls[0]?.slot).toBeUndefined();
	});

	it("gives a dismissal its slot the same way", async () => {
		const { calls } = await call(["schedules", "dismiss", "a.md", "2026-11-24T10:15:00.000Z"]);
		expect(calls[0]?.name).toBe("schedules dismiss");
		expect(calls[0]?.slot?.toISOString()).toBe("2026-11-24T10:15:00.000Z");
	});
});

describe("dispatch: usage errors exit 2 and reach no handler", () => {
	const refused: Array<[string[], RegExp]> = [
		[["bogus"], /unknown command 'bogus'/],
		[["schedules"], /unknown schedules subcommand ''/],
		[["schedules", "bogus"], /unknown schedules subcommand 'bogus'/],
		[["permissions"], /unknown permissions subcommand ''/],
		[["permissions", "bogus"], /unknown permissions subcommand 'bogus'/],
		[["run", "x.md", "--nope"], /unknown option --nope/],
		[["run", "x.md", "--vault"], /--vault requires a value/],
		[["schedules", "catch-up", "a.md", "yesterday"], /'yesterday' is not a slot/],
		[["schedules", "catch-up", "a.md", "2026-11-24T10:15:00.000Z", "extra"], /at most one slot/],
		[["schedules", "dismiss", "a.md", "soon"], /'soon' is not a slot/],
	];

	for (const [argv, message] of refused) {
		it(`vaultore ${argv.join(" ")}`, async () => {
			const { code, calls, err } = await call(argv);
			expect(code).toBe(2);
			expect(calls).toHaveLength(0);
			expect(err).toMatch(message);
			expect(err).toContain("Usage:");
		});
	}

	it("refuses a flag of another command with that command's usage lines only (#324)", async () => {
		const { code, calls, err } = await call(["schedules", "revoke", "a.md", "--yes"]);
		expect(code).toBe(2);
		expect(calls).toHaveLength(0);
		expect(err).toBe(
			"error: --yes is not an option of 'vaultore schedules revoke'\n\n" +
				"Usage:\n  vaultore schedules revoke <workflow.md>... [--vault <dir>]\n\n" +
				"Run 'vaultore --help' for what each option does.\n"
		);
	});
});

describe("dispatch: --version, --help and no command", () => {
	it("prints the version and exits 0, whatever the command", async () => {
		for (const argv of [["--version"], ["run", "x.md", "--version"]]) {
			const { code, out, calls } = await call(argv);
			expect([code, out, calls.length]).toEqual([0, "9.9.9\n", 0]);
		}
	});

	it("prints the usage and exits 0 for --help", async () => {
		const { code, out, calls } = await call(["schedules", "approve", "--help"]);
		expect([code, out, calls.length]).toEqual([0, USAGE, 0]);
	});

	it("prints the usage and exits 2 without a command", async () => {
		const { code, out } = await call([]);
		expect([code, out]).toEqual([2, USAGE]);
	});

	it("passes a handler's exit code through", async () => {
		const code = await dispatch(["list"], { list: async () => 7 } as unknown as Handlers, {
			out: () => undefined,
			err: () => undefined,
			usage: () => USAGE,
			version: "9.9.9",
		});
		expect(code).toBe(7);
	});
});
