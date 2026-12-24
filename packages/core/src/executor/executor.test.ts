import { describe, expect, it } from "vitest";
import {
	describeEngineFailure,
	extractLastExpression,
	finalizeRunContext,
	orderCells,
	resolveEngine,
} from "./index";

describe("resolveEngine", () => {
	it("lets the workflow's frontmatter win over the configured default", () => {
		const choice = resolveEngine("docker", "colima");
		expect(choice.engine).toBe("docker");
		expect(choice.source).toBe("workflow");
		expect(choice.configuredDefault).toBe("colima");
	});

	it("does not record a configured default when it agrees with the note", () => {
		const choice = resolveEngine("colima", "colima");
		expect(choice.engine).toBe("colima");
		expect(choice.source).toBe("workflow");
		expect(choice.configuredDefault).toBeUndefined();
	});

	it("uses the setting when the note names no engine", () => {
		const choice = resolveEngine(undefined, "podman");
		expect(choice.engine).toBe("podman");
		expect(choice.source).toBe("setting");
		expect(choice.configuredDefault).toBeUndefined();
	});

	it("falls back to the built-in default when neither is set", () => {
		const choice = resolveEngine(undefined, undefined);
		expect(choice.engine).toBe("docker");
		expect(choice.source).toBe("default");
	});
});

describe("describeEngineFailure", () => {
	// The reported symptom: colima selected in settings, every fixture pinning
	// `engine: docker`, and an error naming only docker.
	it("names both the note's engine and the user's default when they differ", () => {
		const message = describeEngineFailure(
			resolveEngine("docker", "colima"),
			"docker daemon not running",
			["colima"]
		);

		expect(message).toContain("docker daemon not running");
		expect(message).toContain("frontmatter requests \"docker\"");
		expect(message).toContain("configured default is \"colima\"");
		expect(message).toContain("Remove \"engine: docker\"");
		expect(message).toContain("Detected on this machine: colima.");
	});

	it("does not blame the note when the engine came from settings", () => {
		const message = describeEngineFailure(
			resolveEngine(undefined, "podman"),
			"podman not found",
			[]
		);

		expect(message).toContain("VaultOre's settings use \"podman\"");
		// The plugin's setting is preset, so it is no choice of the user's.
		expect(message).not.toContain("your configured default");
		expect(message).not.toContain("frontmatter");
		expect(message).toContain("No container runtime was detected");
	});

	it("says what to install when no engine was detected", () => {
		const message = describeEngineFailure(resolveEngine(undefined, "docker"), "spawn docker ENOENT", []);

		expect(message).toContain("Install or start Docker, Podman, Colima (macOS) or Apple container (macOS 26+)");
		expect(message).toContain("https://github.com/cronai-labs/vaultore#requirements");
	});

	it("says what else to change when the engine installed is another one", () => {
		const fromSettings = describeEngineFailure(resolveEngine(undefined, "docker"), "spawn docker ENOENT", []);
		expect(fromSettings).toContain("If it is not docker, also set the default runtime engine to the one you installed");
		expect(fromSettings).toContain("Settings → VaultOre → Default runtime engine");

		const fromNote = describeEngineFailure(resolveEngine("docker", undefined), "spawn docker ENOENT", []);
		expect(fromNote).toContain("If it is not docker, also change \"engine: docker\" in the note to the one you installed");
		expect(fromNote).not.toContain("Settings →");
	});

	it("does not send the user to a default engine that does not run either", () => {
		const other = describeEngineFailure(resolveEngine("docker", "podman"), "not running", ["colima"]);
		expect(other).toContain("Start docker, or change \"engine: docker\" in the note to \"colima\"");
		expect(other).not.toContain("Remove \"engine: docker\"");

		const none = describeEngineFailure(resolveEngine("docker", "podman"), "not running", []);
		expect(none).not.toContain("Remove \"engine: docker\"");
		expect(none).toContain("Install or start");
	});

	it("names the setting to change when another engine was detected", () => {
		const message = describeEngineFailure(resolveEngine(undefined, "docker"), "spawn docker ENOENT", ["podman"]);

		expect(message).toContain("Detected on this machine: podman.");
		expect(message).toContain("Start docker, or set the default runtime engine to \"podman\"");
		expect(message).toContain("Settings → VaultOre → Default runtime engine");
		expect(message).toContain("runtimeEngine in .vaultore/config.json");
		expect(message).not.toContain("Install");
	});

	it("points at the note, not the settings, when the note chose the engine", () => {
		const message = describeEngineFailure(resolveEngine("docker", undefined), "not running", ["podman"]);

		expect(message).toContain("Start docker, or change \"engine: docker\" in the note to \"podman\"");
		expect(message).not.toContain("Settings →");
	});

	it("omits the default clause when the note and the setting agree", () => {
		const message = describeEngineFailure(
			resolveEngine("docker", "docker"),
			"not running",
			["colima", "podman"]
		);

		expect(message).toContain("frontmatter requests \"docker\"");
		expect(message).not.toContain("configured default is");
		expect(message).toContain("Detected on this machine: colima, podman.");
	});
});

// The parser refuses a dependency cycle, so no note reaches the executor with
// one. Handed cells it cannot order, it must still not answer with document
// order, which ran each cell against its dependency's output from an earlier
// run and reported the run completed (#45).
describe("orderCells", () => {
	const cell = (id: string, ...depends: string[]) =>
		({ attributes: { id, type: "ts", depends } }) as never;
	const ids = (cells: Array<{ attributes: { id: string } }>) =>
		cells.map((ordered) => ordered.attributes.id);

	it("puts a cell after the cells it depends on", () => {
		expect(ids(orderCells([cell("report", "fetch"), cell("fetch")]))).toEqual([
			"fetch",
			"report",
		]);
	});

	it("keeps document order among cells that are ready together", () => {
		expect(ids(orderCells([cell("b"), cell("a"), cell("c", "a")]))).toEqual(["b", "a", "c"]);
	});

	// A queue, not levels: a cell joins when its last dependency has left the
	// queue, behind the cells already waiting. This is the order Ore §8 gives,
	// with the same four cells as its example.
	it("runs a cell that was ready from the start before cells that became ready", () => {
		expect(ids(orderCells([cell("a"), cell("b", "a"), cell("c"), cell("d", "a")]))).toEqual([
			"a",
			"c",
			"b",
			"d",
		]);
		expect(ids(orderCells([cell("a"), cell("b", "c"), cell("c"), cell("d", "a")]))).toEqual([
			"a",
			"c",
			"d",
			"b",
		]);
	});

	it("throws for cells it cannot order and names them", () => {
		expect(() => orderCells([cell("a", "b"), cell("b", "a"), cell("c")])).toThrow(
			"Cells cannot be ordered, their dependencies never complete: a, b"
		);
	});
});

describe("finalizeRunContext", () => {
	const runContext = {
		runId: "r1",
		runDir: "_vaultore/runs/wf/r1",
		runBaseDir: "_vaultore/runs/wf",
		startedAt: "2026-08-19T07:03:43.626Z",
		workflowPath: "wf.md",
		outputRoot: "_vaultore",
		trigger: { kind: "manual" as const },
	};

	function capturingPlatform() {
		const written = new Map<string, string>();
		return {
			written,
			platform: {
				writeFile: async (path: string, content: string) => {
					written.set(path, content);
				},
			} as never,
		};
	}

	function output(status: string, duration: number) {
		return { meta: { status, duration } } as never;
	}

	// The live run left run.json at {"status":"running"} hours after it failed.
	it("records a terminal status instead of leaving the run open", async () => {
		const { platform, written } = capturingPlatform();
		await finalizeRunContext(platform, runContext, ["a", "b"], new Map([
			["a", output("success", 209)],
			["b", output("success", 175)],
		]));

		const record = JSON.parse(written.get("_vaultore/runs/wf/r1/run.json") as string);
		expect(record.status).toBe("completed");
		expect(record.finishedAt).toBeTruthy();
		expect(record.durationMs).toBeGreaterThanOrEqual(0);
		expect(record.cells).toEqual([
			{ cellId: "a", status: "success", durationMs: 209 },
			{ cellId: "b", status: "success", durationMs: 175 },
		]);
	});

	it("marks the run failed when any cell failed", async () => {
		const { platform, written } = capturingPlatform();
		await finalizeRunContext(platform, runContext, ["a", "b"], new Map([
			["a", output("success", 209)],
			["b", output("error", 927554)],
		]));

		expect(JSON.parse(written.get("_vaultore/runs/wf/r1/run.json") as string).status).toBe("failed");
	});

	it("summarises only the cells this run executed, not hydrated ones", async () => {
		const { platform, written } = capturingPlatform();
		await finalizeRunContext(platform, runContext, ["b"], new Map([
			["a", output("error", 1)],   // stale, from an earlier run
			["b", output("success", 5)],
		]));

		const record = JSON.parse(written.get("_vaultore/runs/wf/r1/run.json") as string);
		expect(record.status).toBe("completed");
		expect(record.cells).toHaveLength(1);
		expect(record.cells[0].cellId).toBe("b");
	});

	// A throw part-way through leaves `ran` holding only cells that were
	// persisted — all green — so inferring status from them alone would report a
	// failed run as "completed".
	it("records an escaping error rather than inferring success from the cells that did run", async () => {
		const { platform, written } = capturingPlatform();
		await finalizeRunContext(
			platform,
			runContext,
			["a"],
			new Map([["a", output("success", 209)]]),
			new Error('Container runtime "docker" is not available: daemon not running')
		);

		const record = JSON.parse(written.get("_vaultore/runs/wf/r1/run.json") as string);
		expect(record.status).toBe("aborted");
		expect(record.error).toMatch(/docker" is not available/);
	});

	it("omits the error field and stays completed on a clean run", async () => {
		const { platform, written } = capturingPlatform();
		await finalizeRunContext(platform, runContext, ["a"], new Map([["a", output("success", 1)]]));

		const record = JSON.parse(written.get("_vaultore/runs/wf/r1/run.json") as string);
		expect(record.status).toBe("completed");
		expect(record.error).toBeUndefined();
	});

	it("omits durationMs rather than emitting NaN for an unparseable start time", async () => {
		const { platform, written } = capturingPlatform();
		await finalizeRunContext(
			platform,
			{ ...runContext, startedAt: "not a date" },
			["a"],
			new Map([["a", output("success", 1)]])
		);

		const record = JSON.parse(written.get("_vaultore/runs/wf/r1/run.json") as string);
		expect(record).not.toHaveProperty("durationMs");
	});

	it("never masks the error already propagating out of the run", async () => {
		const platform = {
			writeFile: async () => {
				throw new Error("disk full");
			},
		} as never;

		await expect(
			finalizeRunContext(platform, runContext, ["a"], new Map([["a", output("success", 1)]]))
		).resolves.toBe("completed");
	});
});

describe("extractLastExpression", () => {
	it("returns a cell that is only a string literal as its output", () => {
		// Babel files a leading string literal under program.directives, not body.
		const { body, lastExpression } = extractLastExpression('"text";');
		expect(lastExpression).toBe('"text"');
		expect(body).toBe("");
	});

	it("takes the last of several leading string literals", () => {
		const { body, lastExpression } = extractLastExpression("'a';\n'b';\n");
		expect(lastExpression).toBe("'b'");
		expect(body).toBe("'a';");
	});

	it("still returns the last statement after a directive", () => {
		const { body, lastExpression } = extractLastExpression('"use strict"; 1;');
		expect(lastExpression).toBe("1");
		expect(body).toBe('"use strict";');
	});

	it("returns undefined when the last statement is not an expression", () => {
		expect(extractLastExpression('"use strict"; const x = 1;').lastExpression).toBe("undefined");
	});
});
