# What VaultOre keeps, upgrading and uninstalling

## Where VaultOre keeps things

| Where | What | Written by |
|---|---|---|
| **In the vault** | | |
| `.obsidian/plugins/vaultore/` | The plugin; `data.json` holds its settings | Obsidian, the plugin |
| `_vaultore/` (the output folder setting) | `runs/<workflow>/<run id>/`: each run's record, each cell's JSON and Markdown; `runs/<workflow>/index.json` | both runners |
| Your workflow notes | The `ore-output` callout under each cell that ran | both runners |
| Wherever a workflow writes | What its cells write with `vault.write` or into the mounted vault | your workflows |
| `.vaultore/` | Created by every run that may read the vault, so a cell cannot plant it; `config.json` holds the CLI's settings | both runners |
| **Outside the vault**, per account (`~/.config/vaultore/`; `%APPDATA%\vaultore\` on Windows) | | |
| `locks/` | One lock file per running note, removed when the run ends | both runners |
| `slots/` | What each scheduled occurrence came to, and missed runs; 30 days at most | both runners |
| `settings.json` | "Late after", for your account on this computer | both runners |
| `answers.json` and `.lock` | Your answers to notes' permission requests, for runs you start, per vault and note, with the content they were given for | both runners, while they share answers (the default) |
| `answers-obsidian.json`, `answers-cli.json` and `.lock` | The same, each runner's own, when you chose not to share them | each runner |
| `schedules.json` and `.lock` | **Run scheduled workflows**, and each approved note with who runs it, per vault | both runners |
| `schedules.json.imports.json` | Which `approvals.json` of an earlier version was copied in, with its SHA-256, so it is copied once | both runners |
| `agents/` | One lock per vault while `vaultore agent` runs it, which Obsidian reads to say whether it does | the agent |
| **Elsewhere** | | |
| Obsidian's secret storage | The API keys you stored there; VaultOre only reads them | you |
| Your container engine | The images cells ran in (`oven/bun:1-alpine`, and any `runtime.image` a note names) | your engine |

All of it is found from your account's home directory, not from `$HOME` or `$XDG_CONFIG_HOME`, so that no environment can separate the two runners; nothing moves it. The agent's approvals of earlier versions (`approvals.json`, also in `$XDG_CONFIG_HOME/vaultore` when that was set) are copied into `schedules.json` once, as notes the agent runs, by whichever runner starts first; the old file is left as it was and no longer read, and a change to it afterwards is reported, not copied.

## Upgrading

Each release's notes, and the [changelog](../CHANGELOG.md), say under **Breaking changes** and
**Upgrading** what a release asks of you. Update the plugin and the CLI together where you use both: they read each other's
files in `~/.config/vaultore/`. An older runner treats a scheduled occurrence it cannot read as
taken, so it never runs one twice, but it may not show it; versioned formats and a warning about
a newer runner are planned ([#278](https://github.com/cronai-labs/vaultore/issues/278)).

The CLI is updated with `npm install -g @cronai/vaultore@latest`; built from source, with
`git pull`, `bun install` and `bun run build`.

## Uninstalling

**Uninstall** in **Settings → Community plugins** removes `.obsidian/plugins/vaultore/` with
the plugin's settings; disabling it only stops it. Its scheduling approvals and your permission answers are in
`~/.config/vaultore/` (step 4). What stays, to remove by hand
if you want it gone:

1. **The output folder** (`_vaultore/` by default) in each vault: your run records. Keep it if
   you need them.
2. **The result callouts** in your workflow notes: they are part of the notes. Delete them in
   the notes, or keep them.
3. **`.vaultore/`** in each vault: the CLI's settings.
4. **`~/.config/vaultore/`** (`%APPDATA%\vaultore\` on Windows): shared by the plugin and the
   CLI, so remove it once you use neither, after stopping `vaultore agent`. With
   `XDG_CONFIG_HOME` set, also an old `approvals.json` in `$XDG_CONFIG_HOME/vaultore` that VaultOre no longer reads.
5. **API keys** you stored in Obsidian's secret storage for VaultOre.
6. **Container images** VaultOre ran, if nothing else uses them: `docker image rm
   oven/bun:1-alpine`, or your engine's equivalent.

The CLI is removed with `npm uninstall -g @cronai/vaultore`, or, built from source, with its
checkout. A command that lists and removes all of this:
[#275](https://github.com/cronai-labs/vaultore/issues/275).
