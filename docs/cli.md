# The command-line runner

The command-line runner, `@cronai/vaultore`, runs the same workflows without Obsidian, on any
folder of Markdown. It needs Node.js 20 or later and, like the plugin, a container engine for
TypeScript and shell cells:

```bash
npm install -g @cronai/vaultore
vaultore --version
```

Or run it without installing: `npx @cronai/vaultore run <workflow.md>`. Each version on npm is
published from this repository's release workflow with a provenance statement, which
`npm audit signatures` checks after an install. A Homebrew formula is planned
([#365](https://github.com/cronai-labs/vaultore/issues/365)).

From a checkout instead:

```bash
git clone https://github.com/cronai-labs/vaultore.git
cd vaultore && bun install && bun run build
alias vaultore="node $PWD/packages/cli/dist/cli.js"
```

```
vaultore run <workflow.md> [--vault <dir>] [--config-dir <name>] [--cell <id>] [--skip-deps] [--yes] [--quiet]
vaultore list [--vault <dir>] [--config-dir <name>]
vaultore agent [--vault <dir>] [--config-dir <name>] [--rescan <seconds>] [--keep-days <n>] [--quiet]
vaultore schedules list [--vault <dir>] [--config-dir <name>]
vaultore schedules approve <workflow.md>... [--owner agent|obsidian] [--allow <names>] [--deny <names>] [--vault <dir>] [--config-dir <name>]
vaultore schedules revoke <workflow.md>... [--vault <dir>]
vaultore schedules export [--vault <dir>] [--config-dir <name>] [--out <file>]
vaultore schedules log [<workflow.md>] [--vault <dir>]
vaultore schedules catch-up <workflow.md> [<slot>] [--vault <dir>] [--config-dir <name>] [--quiet]
vaultore schedules dismiss <workflow.md> [<slot>] [--vault <dir>]
vaultore schedules late-after [<minutes> | default]
vaultore permissions forget <workflow.md> [<permission>...] [--vault <dir>]
vaultore permissions share [on | off]
vaultore --version | --help
```

- Settings come from `<vault>/.vaultore/config.json` (read again when it changes, and changed under a lock, so commands running at once, an agent and a `vaultore run`, keep each other's changes; one that is not JSON is refused, not replaced): `defaultProvider`, `defaultModel`,
  `aiTemperature`, `aiMaxTokens`, `aiTimeoutSeconds`, `runtimeEngine`, `outputRoot`. API keys come from the environment
  (`VAULTORE_OPENAI_APIKEY` or `OPENAI_API_KEY`, `VAULTORE_ANTHROPIC_APIKEY` or
  `ANTHROPIC_API_KEY`).
- `--config-dir <name>`: when Obsidian is set to use another config folder than `.obsidian`,
  name it, so that it is skipped when looking for workflows and hidden from cells.
- In `vaultore run`, permissions at `ask` that are not answered yet are denied for the run unless you pass `--yes`; `--yes` allows them, and
  that answer is kept for this account on this computer, until the note changes, in `~/.config/vaultore/answers.json`, which Obsidian uses too: an answer given in either applies in both, a Deny included, which `--yes` does not change. Whether they share answers is your choice: `vaultore permissions share off` (or Obsidian's **Share permission answers with vaultore**) gives each its own file, and each asks for itself; switching copies nothing. A run says which kept answer it used. A run without `--yes` stores nothing. `vaultore permissions forget <note.md> [<permission>...]` forgets a note's answers, or those named, so that the next run asks again; in Obsidian, the command **Forget permission answers for this note** does the same.
- `vaultore agent` is a scheduler daemon. **It runs a scheduled note only after
  `vaultore schedules approve <note.md>`**, or **By the agent** in Obsidian's settings, and only while the note's frontmatter and cells are
  what you approved: an edit to either, including one that arrives through sync, stops it until
  you approve again. `vaultore schedules list` shows where each note stands and who runs it, and the agent
  names what it does not run. It runs each note with the permissions approved: answer an `ask` with `vaultore schedules approve <note.md> --allow network` (or `--deny`); `schedules approve` prints what each permission is and what changed since the last approval. `vaultore agent --yes` was removed. One agent runs a vault at a time; a second one is refused.
- `vaultore schedules approve --owner obsidian` hands a note to Obsidian instead; approving it for the other runner hands it over. The approvals are kept outside the vault, so that sync cannot deliver one, in one file Obsidian reads too ([where](state.md#where-vaultore-keeps-things)).
- A note runs once at a time, whether Obsidian, `vaultore run` or `vaultore agent` starts it: a
  second run is refused and told who has the note
  ([one run per note](../specs/ore-implementation.md)). This holds for one account on one
  computer ([several computers](scheduling.md#several-computers-one-synced-vault)).
- Scheduled runs, missed runs and "Late after" work as in Obsidian
  ([Scheduling](scheduling.md)).
- `vaultore schedules export` writes the manifest that hands scheduled workflows to CronAI
  ([handover spec](../specs/cronai-handover-spec.md)).

More in [docs/interoperability.md](interoperability.md).
