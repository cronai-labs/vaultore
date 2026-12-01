import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { WorkflowExecutor } from "./index";
import { filesystemPlatform, makeIntegrationVaultRoot } from "../testing/integration-vault";

/**
 * What a TS cell that throws reports (#371), against a real container: its
 * message first, not Bun's excerpt of the script VaultOre generates around the
 * cell. Needs a running engine: VAULTORE_IT_ENGINE, default colima.
 *
 *   bun run --cwd packages/core test:integration
 */

let root: string;

beforeAll(() => {
	root = makeIntegrationVaultRoot();
	mkdirSync(join(root, "Notes"));
});

afterAll(() => {
	rmSync(root, { recursive: true, force: true });
});

/** Run one `ore:ts` cell with vaultRead and vaultWrite. */
async function runCell(code: string) {
	const content = `---
ore: true
name: it
permissions:
  network: deny
  vaultRead: allow
  vaultWrite: allow
---

\`\`\`ore:ts id=c
${code}
\`\`\`
`;
	writeFileSync(join(root, "wf.md"), content);
	const workflow = await new WorkflowExecutor().runWorkflow({
		platform: filesystemPlatform(root),
		workflowPath: "wf.md",
		content,
	});
	const output = workflow.outputs.get("c");
	return { status: output?.meta.status, error: output?.meta.error ?? "" };
}

describe("a TS cell that throws reports its message (#371)", { timeout: 180_000 }, () => {
	it("reports a thrown Error as its message alone", async () => {
		const r = await runCell(`throw new Error("boom");`);

		expect(r.status).toBe("error");
		expect(r.error).toBe("boom");
	});

	it("names an error type other than Error", async () => {
		const r = await runCell(`const x: any = undefined;
x.call();`);

		expect(r.status).toBe("error");
		expect(r.error).toMatch(/^TypeError: /);
		expect(r.error).not.toMatch(/\d+ \|/);
	});

	it("reports a value thrown that is not an Error", async () => {
		const r = await runCell(`throw "plain text";`);

		expect(r.error).toBe("plain text");
	});

	it("keeps what the cell wrote to stderr, after the message", async () => {
		const r = await runCell(`console.error("checked 3 notes");
throw new Error("the fourth is missing");`);

		expect(r.error).toBe("the fourth is missing\n\nchecked 3 notes");
	});

	it("reports an error from vault.mkdirp the same way, and applies none of the cell's writes", async () => {
		const r = await runCell(`await vault.write("Notes/before.md", "written before the error");
await vault.mkdirp("wf.md/below");
"unreachable"`);

		expect(r.status).toBe("error");
		expect(r.error).toMatch(/^vault\.mkdirp\("wf\.md\/below"\) failed: /);
		expect(existsSync(join(root, "Notes/before.md"))).toBe(false);
	});

	it("still reports a syntax error with Bun's excerpt, which points at the cell's own line", async () => {
		const r = await runCell(`const = 1;`);

		expect(r.status).toBe("error");
		expect(r.error).toContain("const = 1;");
	});
});
