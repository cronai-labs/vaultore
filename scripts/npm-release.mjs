/**
 * Publishes the CLI's packed tarball to npm, and reads it back (#366). The
 * release's npm job runs it for real; CI runs the preview on every pull
 * request, so the job's own commands are tested before a release needs them.
 *
 *   node scripts/npm-release.mjs publish <tarball>           # preview: what npm has, npm publish --dry-run
 *   node scripts/npm-release.mjs publish <tarball> --apply   # publish, unless npm has this tarball already
 *   node scripts/npm-release.mjs verify <tarball>            # read the published version back and run it
 *
 * The package and version come from the tarball's package.json. A version on
 * npm cannot be replaced, so publishing passes when npm has the version with
 * this tarball (a re-run) and refuses when npm has it with another one.
 * Publishing authenticates through trusted publishing (the job's OIDC token);
 * no npm token is read.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

/** npm's integrity string for a tarball's bytes. */
export function integrityOf(bytes) {
	return `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
}

/** npm answers E404 both for a package that does not exist yet and for a version it does not have. */
export function isNotFound(said) {
	return /\bE404\b/.test(said);
}

/** npm's refusal to publish over this version, which a preview meets between releases. */
export function isPublishedAlready(said, version) {
	return said.includes(`cannot publish over the previously published versions: ${version}`);
}

/** Trusted publishing needs npm 11.5.1 or later. */
export function supportsTrustedPublishing(version) {
	const [major = 0, minor = 0, patch = 0] = version.split(".").map((n) => Number.parseInt(n, 10));
	return major > 11 || (major === 11 && (minor > 5 || (minor === 5 && patch >= 1)));
}

/**
 * What to do, given the integrity npm has for the version (null: none) and
 * this build's. A preview goes on where publishing would refuse: a pull
 * request builds the released version, with other code, until the next release.
 */
export function publishDecision({ published, built, apply }) {
	if (published === null) return { action: "publish", message: "not on npm yet" };
	if (published === built) return { action: "skip", message: "on npm already, with this tarball" };
	if (!apply) return { action: "publish", message: `on npm with another tarball (${published}), as before a version bump` };
	return {
		action: "refuse",
		message: `on npm with another tarball (${published}; this build: ${built}). An npm version cannot be replaced: cut a new version.`,
	};
}

export function parseArgs(argv) {
	const [command, ...rest] = argv;
	if (command !== "publish" && command !== "verify") throw new Error(`the command is publish or verify, got ${command ?? "none"}`);
	let tarball;
	let apply = false;
	for (const arg of rest) {
		if (arg === "--apply") apply = true;
		else if (arg.startsWith("-")) throw new Error(`unknown option ${arg}`);
		else if (tarball === undefined) tarball = arg;
		else throw new Error(`one tarball, got ${tarball} and ${arg}`);
	}
	if (tarball === undefined) throw new Error("name the tarball");
	if (apply && command === "verify") throw new Error("verify only reads; --apply is for publish");
	return { command, tarball, apply };
}

/** Runs npm; resolves with its output, or with the error output when `failOk` and it fails. */
function npm(args, { cwd, failOk = false, env } = {}) {
	try {
		return { ok: true, out: execFileSync("npm", args, { cwd, env: { ...process.env, ...env }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) };
	} catch (err) {
		if (!failOk) throw new Error(`npm ${args.join(" ")} failed:\n${err.stderr ?? err.message}`);
		return { ok: false, out: String(err.stderr ?? "") };
	}
}

/** Registry reads go without any user config: no token, the public registry. */
const ANONYMOUS = { NPM_CONFIG_USERCONFIG: "/dev/null" };

function manifestOf(tarball) {
	return JSON.parse(execFileSync("tar", ["-xzOf", tarball, "package/package.json"], { encoding: "utf8" }));
}

/** The integrity npm has for the version, or null when it has none. */
function publishedIntegrity(spec) {
	const view = npm(["view", spec, "dist.integrity"], { failOk: true, env: ANONYMOUS });
	if (view.ok) return view.out.trim() || null;
	if (isNotFound(view.out)) return null;
	throw new Error(`npm view ${spec} failed:\n${view.out}`);
}

function publish(tarball, apply) {
	const { name, version } = manifestOf(tarball);
	const spec = `${name}@${version}`;
	const built = integrityOf(readFileSync(tarball));
	const decision = publishDecision({ published: publishedIntegrity(spec), built, apply });
	console.log(`${spec}: ${decision.message}`);
	if (decision.action === "refuse") throw new Error(`${spec} is ${decision.message}`);
	if (decision.action === "skip") return;

	// A path npm cannot mistake for a GitHub repository (owner/repo): a
	// relative one without ./ failed 0.5.1's release (#354).
	const args = ["publish", tarball, "--provenance", "--access", "public"];
	if (!apply) {
		const run = npm([...args.filter((a) => a !== "--provenance"), "--dry-run"], { failOk: true, env: ANONYMOUS });
		if (run.ok) console.log(`npm publish --dry-run accepts ${spec}`);
		else if (isPublishedAlready(run.out, version)) console.log(`npm publish --dry-run reads ${spec}, which is on npm already`);
		else throw new Error(`npm publish --dry-run refused ${spec}:\n${run.out}`);
		console.log("Preview only; --apply publishes.");
		return;
	}
	const npmVersion = npm(["--version"]).out.trim();
	if (!supportsTrustedPublishing(npmVersion)) {
		throw new Error(`npm ${npmVersion} cannot publish through trusted publishing; it needs 11.5.1 or later`);
	}
	// ENEEDAUTH here means npm does not trust this workflow: check the
	// package's trusted publisher on npmjs.com (repository, release.yml).
	process.stdout.write(npm(args).out);
}

/**
 * Waits until npm serves the version and its attestation. npm processes a
 * version before serving it, and serves its attestation later still (#395);
 * `npm audit signatures` fails while the attestation is missing. One limit
 * covers both.
 */
export async function waitUntilServed({ spec, version, readVersion, readAttestationStatus, wait, log = console.log, attempts = 60 }) {
	for (let attempt = 1; ; attempt += 1) {
		let missing = "version is not served yet";
		if (readVersion() === version) {
			const status = await readAttestationStatus();
			if (status === 200) return;
			missing = `attestation is not served yet (HTTP ${status})`;
		}
		if (attempt === attempts) throw new Error(`${spec}: the ${missing} after ${attempts} attempts. Re-run this step once npm serves it.`);
		log(`${spec}: the ${missing} (attempt ${attempt} of ${attempts}); trying again.`);
		await wait();
	}
}

/** The status the registry answers for a version's attestations, where `npm audit signatures` reads them; "no answer" when it gives none. */
async function attestationStatus(name, version) {
	try {
		const url = `https://registry.npmjs.org/-/npm/v1/attestations/${encodeURIComponent(name)}@${version}`;
		const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
		await response.body?.cancel();
		return response.status;
	} catch {
		return "no answer";
	}
}

/** 0.5.2 took about five minutes to be served, so this waits about ten. */
async function verify(tarball) {
	const { name, version } = manifestOf(tarball);
	const spec = `${name}@${version}`;
	await waitUntilServed({
		spec,
		version,
		readVersion: () => {
			const view = npm(["view", spec, "version"], { failOk: true, env: ANONYMOUS });
			return view.ok ? view.out.trim() : "";
		},
		readAttestationStatus: () => attestationStatus(name, version),
		wait: () => new Promise((done) => setTimeout(done, 10_000)),
	});
	if (publishedIntegrity(spec) !== integrityOf(readFileSync(tarball))) throw new Error(`npm serves another tarball for ${spec} than this build's`);
	const predicate = npm(["view", spec, "dist.attestations.provenance.predicateType"], { env: ANONYMOUS }).out.trim();
	if (!predicate) throw new Error(`${spec} has no provenance attestation`);
	console.log(`provenance: ${predicate}`);

	const dir = mkdtempSync(join(tmpdir(), "npm-verify-"));
	try {
		writeFileSync(join(dir, "package.json"), '{"private":true}\n');
		npm(["install", "--no-audit", "--no-fund", spec], { cwd: dir, env: ANONYMOUS });
		process.stdout.write(npm(["audit", "signatures"], { cwd: dir, env: ANONYMOUS }).out);
		const reported = execFileSync(join(dir, "node_modules/.bin/vaultore"), ["--version"], { encoding: "utf8" }).trim();
		if (!reported.includes(version)) throw new Error(`the installed vaultore reports ${reported}, not ${version}`);
		console.log(`installed and ran: vaultore ${reported}`);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	try {
		const { command, tarball, apply } = parseArgs(process.argv.slice(2));
		const path = resolve(tarball);
		if (command === "publish") publish(path, apply);
		else await verify(path);
	} catch (err) {
		console.error(`::error::${err instanceof Error ? err.message : String(err)}`);
		process.exitCode = 1;
	}
}
