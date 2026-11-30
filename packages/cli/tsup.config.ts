import { defineConfig } from "tsup";

// The published package (@cronai/vaultore, #346) is the `vaultore` command
// alone, self-contained: core and its dependencies are bundled in, since core
// is not published on its own (#171). The metafile lists what went into the
// bundle, for the third-party notices written after the build.
export default defineConfig({
	entry: { cli: "src/cli.ts" },
	format: ["cjs"],
	sourcemap: true,
	clean: true,
	splitting: false,
	treeshake: true,
	noExternal: [/.*/],
	metafile: true,
	banner: {
		js: "#!/usr/bin/env node",
	},
	onSuccess:
		"node ../../scripts/third-party-notices.mjs dist/metafile-cjs.json dist/THIRD_PARTY_NOTICES.md && cp ../../LICENSE dist/LICENSE",
});
