/**
 * bun.lock records each workspace package's version. `bun install
 * --frozen-lockfile` accepts a stale one, so nothing else notices when a
 * release bumps the manifests and not the lockfile; the next dependency
 * update then drags the change into its diff (#375). version-bump.mjs keeps
 * them in step; this makes a drift a red build.
 *
 *   node --test scripts/lockfile-versions.test.mjs
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { lockfileWorkspaceVersions, setLockfileWorkspaceVersion } from "./lockfile-versions.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const lock = readFileSync(join(ROOT, "bun.lock"), "utf8");
const WORKSPACES = ["packages/cli", "packages/core", "packages/obsidian"];

describe("bun.lock's workspace versions", () => {
	it("match each workspace's package.json", () => {
		const recorded = lockfileWorkspaceVersions(lock, WORKSPACES);
		for (const dir of WORKSPACES) {
			const { version } = JSON.parse(readFileSync(join(ROOT, dir, "package.json"), "utf8"));
			assert.equal(recorded[dir], version, `${dir}: bun.lock says ${recorded[dir]}, package.json ${version}`);
		}
	});
});

describe("setLockfileWorkspaceVersion", () => {
	const sample = `{
  "workspaces": {
    "": {
      "name": "vaultore",
    },
    "packages/cli": {
      "name": "@cronai/vaultore",
      "version": "0.5.0",
      "bin": {
        "vaultore": "./dist/cli.js",
      },
    },
    "packages/core": {
      "name": "@vaultore/core",
      "version": "0.5.0",
      "dependencies": {
        "yaml": "^2.9.1",
      },
    },
  },
  "packages": {
    "yaml": ["yaml@2.9.1", "", {}, "sha512-x"],
  }
}
`;

	it("changes that workspace's version line and nothing else", () => {
		const next = setLockfileWorkspaceVersion(sample, "packages/cli", "0.6.0");
		assert.equal(next, sample.replace('"version": "0.5.0",\n      "bin"', '"version": "0.6.0",\n      "bin"'));
		assert.deepEqual(lockfileWorkspaceVersions(next, ["packages/cli", "packages/core"]), {
			"packages/cli": "0.6.0",
			"packages/core": "0.5.0",
		});
	});

	it("refuses a workspace bun.lock does not hold, rather than leave it as it is", () => {
		assert.throws(() => setLockfileWorkspaceVersion(sample, "packages/obsidian", "0.6.0"), /packages\/obsidian/);
	});
});
