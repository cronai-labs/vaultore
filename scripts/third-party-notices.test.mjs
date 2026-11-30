/**
 * The notices of a bundle's packages (#346): found from esbuild's metafile,
 * each with its licence text, and a refusal for a package without one.
 *
 *   node --test scripts/third-party-notices.test.mjs
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { NOTICES_MARKER, bundledPackages, noticeOf, renderNotices, renderNoticesComment } from "./third-party-notices.mjs";

function fakePackage(root, name, pkg, licence) {
	const dir = join(root, "node_modules", name);
	mkdirSync(join(dir, "dist"), { recursive: true });
	writeFileSync(join(dir, "package.json"), JSON.stringify({ name, version: "1.2.3", ...pkg }));
	writeFileSync(join(dir, "dist/index.js"), "");
	if (licence) writeFileSync(join(dir, "LICENSE"), licence);
	return dir;
}

test("finds each bundled package once, scoped ones included, and nothing outside node_modules", (t) => {
	const root = mkdtempSync(join(tmpdir(), "notices-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	fakePackage(root, "yaml", { license: "ISC" }, "ISC text");
	fakePackage(root, "@babel/parser", { license: "MIT" }, "MIT text");
	const metafile = {
		inputs: {
			"src/cli.ts": {},
			"node_modules/yaml/dist/index.js": {},
			"node_modules/yaml/dist/other.js": {},
			"node_modules/@babel/parser/dist/index.js": {},
		},
	};

	const packages = bundledPackages(metafile, root);

	assert.deepEqual([...packages.keys()].sort(), ["@babel/parser", "yaml"]);
});

test("a notice holds the name, version, licence and the licence text", (t) => {
	const root = mkdtempSync(join(tmpdir(), "notices-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const dir = fakePackage(root, "yaml", { license: "ISC" }, "Copyright Someone\n");

	const notice = noticeOf("yaml", dir);

	assert.deepEqual(notice, { name: "yaml", version: "1.2.3", license: "ISC", text: "Copyright Someone" });
	assert.match(renderNotices([notice]), /## yaml 1\.2\.3\n\nLicence: ISC\n\n```text\nCopyright Someone\n```/);
});

test("refuses a package without a licence file, naming it", (t) => {
	const root = mkdtempSync(join(tmpdir(), "notices-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const dir = fakePackage(root, "bare", { license: "MIT" }, undefined);

	assert.throws(() => noticeOf("bare", dir), /bare \(MIT\): no licence file/);
});

test("refuses a package whose package.json names no licence", (t) => {
	const root = mkdtempSync(join(tmpdir(), "notices-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const dir = fakePackage(root, "unlicensed", {}, "text");

	assert.throws(() => noticeOf("unlicensed", dir), /unlicensed: package\.json names no licence/);
});

// The plugin's main.js ships alone, so its notices are a comment at its end (#347).
test("the notices as a comment cannot end it early, and carry the marker the packaging step looks for", () => {
	const notice = { name: "odd", version: "1.0.0", license: "MIT", text: "Copyright /* someone */ 2026" };

	const comment = renderNoticesComment([notice]);

	assert.ok(comment.startsWith(`\n/*! ${NOTICES_MARKER}\n`));
	assert.ok(comment.endsWith("*/\n"));
	assert.equal(comment.indexOf("*/"), comment.length - 3);
	assert.match(comment, /Copyright \/\* someone \* \/ 2026/);
	new Function(comment);
});
