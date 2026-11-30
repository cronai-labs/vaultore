/**
 * Packs the CLI as npm would publish it, checks that `npm publish --dry-run`
 * accepts the tarball (#354), installs it into an empty folder outside the
 * repository, and runs it: `vaultore --version`, then the hello-world fixture
 * in a scratch vault (#346). Run after `bun run build`.
 *
 *   node scripts/cli-pack-check.mjs            # engine: VAULTORE_IT_ENGINE, default colima
 *
 * The scratch folders live under ~/.cache (colima shares only the home folder
 * with its VM) and are removed afterwards. Fails, saying what, when the
 * tarball holds other files than expected, declares a dependency, or does not
 * run.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const repo = resolve(import.meta.dirname, "..");
const cli = join(repo, "packages/cli");
const manifest = JSON.parse(readFileSync(join(cli, "package.json"), "utf8"));
const EXPECTED_FILES = ["README.md", "dist/LICENSE", "dist/THIRD_PARTY_NOTICES.md", "dist/cli.js", "package.json"];

const base = join(homedir(), ".cache");
mkdirSync(base, { recursive: true });
const scratch = mkdtempSync(join(base, "vaultore-pack-"));
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const fail = (message) => {
	console.error(`cli-pack-check: ${message}`);
	process.exitCode = 1;
};

try {
	const packed = JSON.parse(run("npm", ["pack", "--json", "--pack-destination", scratch], cli))[0];
	const files = packed.files.map((f) => f.path).sort();
	if (JSON.stringify(files) !== JSON.stringify(EXPECTED_FILES)) {
		throw new Error(`the tarball holds ${files.join(", ")}; expected ${EXPECTED_FILES.join(", ")}`);
	}
	for (const field of ["dependencies", "peerDependencies", "optionalDependencies"]) {
		if (manifest[field] && Object.keys(manifest[field]).length > 0) {
			throw new Error(`package.json declares ${field}: ${Object.keys(manifest[field]).join(", ")}; the bundle must stand alone`);
		}
	}
	console.log(`packed ${packed.filename}: ${files.length} files, ${packed.size} bytes`);

	// The release's npm job publishes this tarball by path; a dry run checks
	// that npm reads it as this package and version (#354). It needs no login.
	// Between releases the version is on npm already and npm refuses to
	// publish over it, which shows it read the tarball just as well (#363).
	const tarball = join(scratch, packed.filename);
	const spec = `${manifest.name}@${manifest.version}`;
	try {
		run("npm", ["publish", tarball, "--dry-run", "--access", "public"], scratch);
		console.log(`npm publish --dry-run accepts ${spec}`);
	} catch (err) {
		const said = String(err.stderr ?? "");
		if (!said.includes(`cannot publish over the previously published versions: ${manifest.version}`)) throw err;
		console.log(`npm publish --dry-run reads ${spec}, which is on npm already`);
	}

	const install = join(scratch, "install");
	mkdirSync(install);
	writeFileSync(join(install, "package.json"), '{"private":true}\n');
	run("npm", ["install", "--no-audit", "--no-fund", tarball], install);
	const bin = join(install, "node_modules/.bin/vaultore");

	const version = run(bin, ["--version"], install).trim();
	if (!version.includes(manifest.version)) throw new Error(`vaultore --version printed "${version}", not ${manifest.version}`);
	console.log(`installed: ${version}`);

	const vault = join(scratch, "vault");
	mkdirSync(join(vault, ".vaultore"), { recursive: true });
	writeFileSync(
		join(vault, ".vaultore/config.json"),
		`${JSON.stringify({ runtimeEngine: process.env.VAULTORE_IT_ENGINE ?? "colima" })}\n`
	);
	writeFileSync(join(vault, "hello-world.md"), readFileSync(join(repo, "fixtures/canonical/hello-world.md")));
	run(bin, ["run", "hello-world.md", "--vault", vault, "--quiet"], install);
	const runs = join(vault, "_vaultore/runs/hello-world");
	const record = join(runs, readdirSync(runs)[0], "transform.json");
	const value = JSON.parse(readFileSync(record, "utf8")).value;
	if (value !== "HELLO FROM VAULTORE!") throw new Error(`hello-world's transform cell gave ${JSON.stringify(value)}`);
	console.log("ran fixtures/canonical/hello-world.md from the installed package");
} catch (err) {
	fail(err instanceof Error ? (err.stderr ? `${err.message}\n${err.stderr}` : err.message) : String(err));
} finally {
	rmSync(scratch, { recursive: true, force: true });
}
