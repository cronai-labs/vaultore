/**
 * The decisions of scripts/npm-release.mjs, which the release's npm job runs
 * for real and CI runs as a preview on every pull request (#366).
 *
 *   node --test scripts/npm-release.test.mjs
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	integrityOf,
	isNotFound,
	isPublishedAlready,
	parseArgs,
	publishDecision,
	supportsTrustedPublishing,
	waitUntilServed,
} from "./npm-release.mjs";

describe("publishDecision", () => {
	const built = "sha512-built";

	it("publishes a version npm does not have", () => {
		assert.equal(publishDecision({ published: null, built, apply: true }).action, "publish");
		assert.equal(publishDecision({ published: null, built, apply: false }).action, "publish");
	});

	it("skips a version npm has with this tarball, so a re-run passes", () => {
		assert.equal(publishDecision({ published: built, built, apply: true }).action, "skip");
	});

	it("refuses a version npm has with another tarball, since it cannot be replaced", () => {
		const decision = publishDecision({ published: "sha512-other", built, apply: true });
		assert.equal(decision.action, "refuse");
		assert.match(decision.message, /cannot be replaced/);
	});

	it("previews such a version anyway: a pull request builds the released version until the next release", () => {
		assert.equal(publishDecision({ published: "sha512-other", built, apply: false }).action, "publish");
	});
});

describe("npm's answers", () => {
	it("reads E404 as not published, for a missing package and a missing version alike", () => {
		assert.equal(isNotFound("npm error code E404\nnpm error 404 Not Found - GET https://registry.npmjs.org/x"), true);
		assert.equal(isNotFound("npm error code E401"), false);
	});

	it("reads npm's refusal to publish over a version, for that version only", () => {
		const said = "npm error You cannot publish over the previously published versions: 0.5.3.";
		assert.equal(isPublishedAlready(said, "0.5.3"), true);
		assert.equal(isPublishedAlready(said, "0.5.4"), false);
		assert.equal(isPublishedAlready("npm error code E403", "0.5.3"), false);
	});
});

describe("supportsTrustedPublishing", () => {
	it("needs npm 11.5.1 or later", () => {
		for (const v of ["11.5.1", "11.19.0", "12.0.0"]) assert.equal(supportsTrustedPublishing(v), true, v);
		for (const v of ["11.5.0", "11.4.2", "10.9.2"]) assert.equal(supportsTrustedPublishing(v), false, v);
	});
});

describe("waitUntilServed", () => {
	/** Answers one item per call and repeats the last; counts the waits instead of waiting. */
	const registry = ({ versions, attestations }) => {
		const next = (list) => (list.length > 1 ? list.shift() : list[0]);
		const seen = { waits: 0, attestationReads: 0, said: [] };
		return {
			seen,
			options: {
				spec: "p@1.0.0",
				version: "1.0.0",
				readVersion: () => next(versions),
				readAttestationStatus: async () => {
					seen.attestationReads += 1;
					return next(attestations);
				},
				wait: async () => {
					seen.waits += 1;
				},
				log: (line) => seen.said.push(line),
				attempts: 5,
			},
		};
	};

	it("waits on while the version is served and its attestation is still 404 (#395)", async () => {
		const { seen, options } = registry({ versions: ["", "1.0.0"], attestations: [404, 404, 200] });
		await waitUntilServed(options);
		assert.equal(seen.waits, 3);
		assert.match(seen.said[0], /version is not served yet/);
		assert.match(seen.said[1], /attestation is not served yet \(HTTP 404\)/);
	});

	it("does not wait when both are served, and asks for no attestation before the version", async () => {
		const both = registry({ versions: ["1.0.0"], attestations: [200] });
		await waitUntilServed(both.options);
		assert.equal(both.seen.waits, 0);

		const none = registry({ versions: [""], attestations: [200] });
		await assert.rejects(waitUntilServed(none.options), /version is not served/);
		assert.equal(none.seen.attestationReads, 0);
	});

	it("gives up within one limit for both, naming what is missing", async () => {
		const { seen, options } = registry({ versions: ["", "", "1.0.0"], attestations: [404] });
		await assert.rejects(waitUntilServed(options), /p@1\.0\.0.*attestation is not served.*HTTP 404.*Re-run/s);
		assert.equal(seen.waits, 4);
	});
});

describe("integrityOf", () => {
	it("is npm's sha512 integrity of the bytes", () => {
		assert.equal(
			integrityOf(Buffer.from("abc")),
			"sha512-3a81oZNherrMQXNJriBBMRLm+k6JqX6iCp7u5ktV05ohkpkqJ0/BqDa6PCOj/uu9RU1EI2Q86A4qmslPpUyknw=="
		);
	});
});

describe("parseArgs", () => {
	it("takes a command, a tarball and --apply", () => {
		assert.deepEqual(parseArgs(["publish", "cli/x.tgz", "--apply"]), { command: "publish", tarball: "cli/x.tgz", apply: true });
		assert.deepEqual(parseArgs(["verify", "cli/x.tgz"]), { command: "verify", tarball: "cli/x.tgz", apply: false });
	});

	it("refuses an unknown command, an unknown flag, a missing tarball and --apply on verify", () => {
		assert.throws(() => parseArgs(["push", "x.tgz"]), /command/);
		assert.throws(() => parseArgs(["publish", "x.tgz", "--force"]), /--force/);
		assert.throws(() => parseArgs(["publish"]), /tarball/);
		assert.throws(() => parseArgs(["verify", "x.tgz", "--apply"]), /--apply/);
	});
});
