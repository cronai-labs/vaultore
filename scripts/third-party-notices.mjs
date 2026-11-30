/**
 * Writes the notices of every package bundled into a build, from esbuild's
 * metafile: name, version, licence, and the package's own licence text (#346).
 * MIT, ISC and similar licences ask for their notice in every copy, and a
 * bundle is a copy.
 *
 *   node scripts/third-party-notices.mjs <metafile.json> <out.md>
 *
 * Fails, naming the package, when a bundled package has no licence file or no
 * licence field: a notice cannot be made up.
 */
import { existsSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/** The package directories of the inputs under a node_modules folder, by package name. */
export function bundledPackages(metafile, base) {
	const dirs = new Map();
	for (const input of Object.keys(metafile.inputs)) {
		const at = input.lastIndexOf("node_modules/");
		if (at === -1) continue;
		const rest = input.slice(at + "node_modules/".length).split("/");
		const name = rest[0].startsWith("@") ? `${rest[0]}/${rest[1]}` : rest[0];
		const dir = realpathSync(resolve(base, input.slice(0, at + "node_modules/".length) + name));
		dirs.set(name, dir);
	}
	return dirs;
}

export function noticeOf(name, dir) {
	const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
	const file = readdirSync(dir).find((entry) => /^(licen[cs]e|copying)(\.(md|txt))?$/i.test(entry));
	if (!pkg.license) throw new Error(`${name}: package.json names no licence`);
	if (!file) throw new Error(`${name} (${pkg.license}): no licence file in ${dir}`);
	return { name, version: pkg.version, license: pkg.license, text: readFileSync(join(dir, file), "utf8").trim() };
}

export function renderNotices(notices) {
	const sections = notices.map(
		(n) => `## ${n.name} ${n.version}\n\nLicence: ${n.license}\n\n\`\`\`text\n${n.text}\n\`\`\``
	);
	return `# Third-party notices\n\nThis package bundles the following packages, each under its own licence.\n\n${sections.join("\n\n")}\n`;
}

/**
 * The notices as one block comment, for the end of a bundle that ships
 * alone (the plugin's main.js, #347). A "*\/" inside a licence text would end
 * the comment early, so it is written "* /".
 */
export function renderNoticesComment(notices) {
	const body = renderNotices(notices).replaceAll("*/", "* /");
	return `\n/*! ${NOTICES_MARKER}\n\n${body}*/\n`;
}

/** The first line of the comment block, which the packaging step looks for. */
export const NOTICES_MARKER = "Third-party notices of the packages bundled into this file";

/** The notices of every package a build bundled, sorted by name. */
export function noticesFor(metafile, base) {
	return [...bundledPackages(metafile, base)]
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([name, dir]) => noticeOf(name, dir));
}

if (import.meta.url === `file://${process.argv[1]}`) {
	const [metafilePath, out] = process.argv.slice(2);
	if (!metafilePath || !out || !existsSync(metafilePath)) {
		console.error("usage: node scripts/third-party-notices.mjs <metafile.json> <out.md>");
		process.exit(2);
	}
	const metafile = JSON.parse(readFileSync(metafilePath, "utf8"));
	const notices = noticesFor(metafile, resolve(dirname(metafilePath), ".."));
	writeFileSync(out, renderNotices(notices));
	console.log(`${out}: ${notices.map((n) => `${n.name} ${n.license}`).join(", ")}`);
}
