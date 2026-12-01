/**
 * The workspace versions bun.lock records, read and set as text (#375).
 *
 * bun.lock is JSON with trailing commas, so it is edited line by line: each
 * workspace's block starts with its folder, then "name", then "version". Only
 * that version line changes; dependencies stay exactly as bun resolved them.
 */

function versionLine(dir) {
	const quoted = dir.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
	return new RegExp(`(\\n\\s*"${quoted}": \\{\\n\\s*"name": "[^"\\n]+",\\n\\s*"version": ")([^"\\n]+)(")`, "g");
}

/** The version bun.lock records for each of `dirs`; throws for one it does not hold. */
export function lockfileWorkspaceVersions(lock, dirs) {
	const versions = {};
	for (const dir of dirs) {
		const matches = [...lock.matchAll(versionLine(dir))];
		if (matches.length !== 1) throw new Error(`bun.lock has ${matches.length} version lines for the workspace ${dir}, expected 1`);
		versions[dir] = matches[0][2];
	}
	return versions;
}

/** bun.lock with the workspace in `dir` at `version`. */
export function setLockfileWorkspaceVersion(lock, dir, version) {
	lockfileWorkspaceVersions(lock, [dir]);
	return lock.replace(versionLine(dir), `$1${version}$3`);
}
