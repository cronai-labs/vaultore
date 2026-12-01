# Interoperability

VaultOre is core-first by design: all engine logic lives in
`@vaultore/core`, and each surface (today the Obsidian plugin and the CLI)
is a thin adapter. This document maps
the interop surfaces and how VaultOre relates to neighboring formats and
tools.

## Running Without Obsidian

### `vaultore` CLI

`@cronai/vaultore` provides a standalone binary with a plain-filesystem
`PlatformAdapter` — any directory of markdown is a vault.

Install it with `npm install -g @cronai/vaultore`, or build it from a checkout, as the
[README](../README.md#command-line-interface) shows.

```bash
vaultore run Workflows/digest.md --vault ~/notes     # headless run
vaultore run Workflows/digest.md --cell fetch --yes  # single cell, auto-grant asks
vaultore list --vault ~/notes                        # discover workflow notes
vaultore schedules approve Workflows/digest.md --allow network  # let the agent run this note, answering its ask
vaultore schedules list --vault ~/notes              # scheduled notes, who runs them, and their approval
vaultore agent --vault ~/notes                       # headless scheduler daemon
vaultore schedules export --out schedules.json       # CronAI handover manifest
```

Conventions that differ from the plugin, on purpose:

| Concern | Plugin | CLI |
|---------|--------|-----|
| Settings | Obsidian settings UI | `<vault>/.vaultore/config.json` |
| Secrets | Obsidian secret storage | Environment (`VAULTORE_OPENAI_APIKEY`, `OPENAI_API_KEY`, …) |
| Permission prompts | Modal dialog | Non-interactive: denied for the run unless `--yes`. Answers of both are kept in one file outside the vault (`~/.config/vaultore/answers.json`), for the account on this computer, bound to the note's content |
| Scheduled runs and catch-ups | The permissions held by the note's approval, answered in the approval dialog; never the modal | The same, answered with `schedules approve --allow/--deny`; `vaultore agent --yes` was removed |
| Scheduling | Only notes approved for Obsidian (path, and content or, by a setting, schedule and permissions), while Obsidian is open | `vaultore agent` runs only notes approved for it (path and content); one file outside the vault holds both runners' approvals, one per note |

The same workflow note produces the same run either way — outputs, run
JSON, and artifact indexes are written by shared core code.

### Headless agent

`vaultore agent` is a local scheduler daemon: it scans the vault,
registers the scheduled workflows you approved, runs them on cron, and
rescans (every 300 seconds unless `--rescan` says otherwise). **A note runs
only after `vaultore schedules approve <note.md>`**, and only while its
frontmatter and cells are what was approved; the agent reads the note and
the approvals again when a run is due, and names every scheduled note it
does not run. A note is approved for the agent or for Obsidian, never both,
in one file both read, kept outside the vault, so on a server that syncs the
vault an approval cannot arrive with it ([permissions spec](../specs/permissions-spec.md) §6;
where exactly: [What VaultOre keeps](state.md#where-vaultore-keeps-things)). One agent
runs a vault at a time. It skips a scheduled run while the previous run of
the same note is still going. Run it under systemd or launchd to keep it
alive, as the user you approved with.

### Embedding as a library

Inside this repository, `packages/cli` exports `NodeAdapter`,
`discoverWorkflows` and `buildScheduleManifest`, and `@vaultore/core` the
parser, executor and scheduler. Neither surface is published: the npm package
`@cronai/vaultore` is the `vaultore` command alone, with core bundled in
(#346). Other tools run it as a command, or build from source to embed it.

## CronAI Schedule Handover

`vaultore schedules export` writes a manifest of the vault's scheduled
workflows, meant to hand them to CronAI infrastructure that runs the same
`vaultore run` CLI. The export exists; the CronAI side does not yet. The
manifest is specified in [specs/cronai-handover-spec.md](../specs/cronai-handover-spec.md);
ownership, drift detection and permissions in the cloud are a design,
[CronAI cloud execution](design/cronai-cloud-execution.md).

## Open Knowledge Format (OKF)

[OKF](https://github.com/GoogleCloudPlatform/knowledge-catalog/blob/main/okf/SPEC.md)
(Apache 2.0) specifies knowledge as Markdown files with YAML frontmatter,
organised in directory bundles and linked with standard Markdown links. Only
`type` is required; `title`, `description` and `tags` are recommended, and
consumers preserve unknown keys. Version 0.2, current when this was written
(2026-10-15), adds provenance (`generated: { by, at }`, replacing v0.1's
`timestamp`), trust (`verified`) and lifecycle (`status: draft | stable |
deprecated`, `stale_after`), with every timestamp an ISO 8601 datetime with
an offset.

What VaultOre does with it today:

- **Output views and artifact indexes are OKF v0.2 concepts.** They carry
  `type` (`VaultOre Output`, `VaultOre Artifacts`), `title`, `description`,
  `tags` and `generated: { by: vaultore/<version>, at }`. The cell's run
  state is `cellStatus`, leaving `status` to OKF's lifecycle, and artifact
  indexes link their files with relative Markdown links
  ([Ore implementation](../specs/ore-implementation.md#outputs-ore-9)).
- **Not yet a bundle.** The output folder has no bundle `index.md`, the JSON
  records are not OKF concepts, and the callouts in workflow notes still use
  wikilinks.
- **Reading a bundle** works like reading any notes: an `ore:ts` cell can
  `vault.read()` OKF files and pass them to an `ore:ai` cell.

An `okf export` command (bundle assembly, wikilink-to-Markdown-link
normalisation, a generated `index.md`) and an OKF ingestion helper are under
consideration ([roadmap](roadmap.md#under-consideration)).

## Obsidian CLI (official)

Obsidian has an official command-line interface
([obsidian.md/help/cli](https://obsidian.md/help/cli); read 2026-10-15: it needs
the Obsidian 1.12 installer and a running app). It composes with VaultOre from the
outside: scripts can prepare or query notes with it and open a workflow
note. `vaultore`, by contrast, works on the vault's files and needs no
running app.

Rule of thumb: drive a **running Obsidian** with the official CLI; drive
the **vault as files** with `vaultore`.

## Quarto (QMD)

Quarto's `.qmd` notebooks are the closest neighbour format: Markdown with
executable ```` ```{python} ````-style cells and YAML frontmatter, rendered
by `quarto render`.

1. **Cell mapping**: the formats translate mechanically.

   | Quarto | VaultOre |
   |--------|----------|
   | ```` ```{python} ```` | ```` ```ore:py ```` (planned) |
   | `#| option: value` cell options | fence attributes (`id=… depends=[…]`) |
   | `engine:` frontmatter | `runtime.engine:` frontmatter |
   | freeze/cache outputs | `_vaultore/runs/` output JSON |

2. **Engine extension**: a `quarto-vaultore` engine that runs `ore:*` cells
   during `quarto render`, which would make workflow notes publishable
   documents. Under consideration; whether Quarto's engine-extension API fits
   needs checking against the Quarto release current when the work starts.

## Surface Map

```
                      @vaultore/core (parser · executor · scheduler · providers)
                                         │
        ┌──────────────┬─────────────────┼──────────────────┬───────────────┐
        ▼              ▼                 ▼                  ▼               ▼
  Obsidian plugin   vaultore CLI    vaultore agent    CronAI runner    quarto-vaultore
  (interactive)     (headless run)  (local cron)      (not built)      (proposed)
        │                                                   ▲
        └── official Obsidian CLI drives the running app    └── schedule manifest handover
```
