# VaultOre

[![MIT License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Obsidian](https://img.shields.io/badge/Obsidian-1.13.0%2B%20desktop-purple.svg)](https://obsidian.md)

VaultOre runs workflows written as Markdown notes: a note holds TypeScript, shell and AI cells,
and VaultOre runs them in order, each code cell in its own container, and writes every result
back under the cell. Workflows can read and write your notes, call OpenAI or Anthropic with
your own key, and run on a cron schedule while Obsidian is open. The note format is Ore, an
open format with its own [specification](https://github.com/cronai-labs/ore-spec).

> [!WARNING]
> **VaultOre runs code from your notes.** A workflow note is executable content: it starts
> containers through your container engine and can, if it declares the permissions, reach the
> network and change files in your vault. A permission a note sets to `allow` applies without
> asking. Only run workflows you have read and trust, including notes that arrive through sync.

## Example

In Obsidian, open the command palette and run **VaultOre: Create example note**, or create a
note with this content:

````markdown
---
ore: true
name: Hello World
---

```ore:ts id=hello
const message = "Hello from VaultOre!";
message;
```

```ore:ts id=shout depends=[hello]
cell("hello").toUpperCase();
```
````

Open the command palette and run **VaultOre: Run all cells**. Each cell runs in a container,
and a callout with its result appears under it; the full output is stored under `_vaultore/`.
This example needs a container engine and no API key.

## Requirements

| | |
|---|---|
| **Obsidian 1.13.0 or later, desktop only** | VaultOre starts programs and reads the vault from disk; it does not load on mobile. Its settings use the settings API that 1.13.0 introduced, so Obsidian's settings search finds them. VaultOre 0.1.3 is the last release for Obsidian 1.11.4 to 1.12 |
| **A container engine, installed and running** | [Docker](https://www.docker.com), [Podman](https://podman.io), [Colima](https://github.com/abiosoft/colima) (macOS), or [Apple `container`](https://github.com/apple/container) (macOS 26+, Apple silicon). Every TypeScript and shell cell runs in it; a workflow with only AI cells needs none |
| **An OpenAI or Anthropic API key** *(optional)* | Only for `ore:ai` cells |

Colima users: see [Known limitations](#known-limitations) for the file-sharing mode to use.
Windows has not been tested; there, VaultOre looks for Docker Desktop or Podman.

## Disclosures

**Network use.**

- **AI cells** send their prompt to `api.openai.com` or `api.anthropic.com`, with your API
  key, when a workflow with an `ore:ai` cell runs and is granted `network`. The prompt can
  contain note contents (`{{note:…}}`) and other cells' outputs.
- **Container images** that are not on your machine yet are downloaded by your container
  engine from its registry (the default image, `oven/bun:1-alpine`, from Docker Hub). VaultOre
  does not contact registries itself.
- **Workflow code** in TS and shell cells reaches the network only when the workflow is
  granted `network: allow`, and can then contact any host.
- Nothing else: no telemetry, no analytics, no update checks.

**Accounts and payment.** AI cells need an account with OpenAI or Anthropic that has paid API
access, and your own API key; the provider bills you for each request. Everything else
(TypeScript and shell cells, scheduling, the CLI) works without an account.

**Runs external programs.** VaultOre starts your container engine's command-line tool
(`docker`, `podman`, `colima` or `container`) to detect it and to run each code cell, and the
cell runs the code written in the note. See the warning above.

**Files outside the vault.** VaultOre reads and writes your notes, its outputs and its
`.vaultore/` folder inside the vault; [Where VaultOre keeps things](docs/state.md#where-vaultore-keeps-things)
lists all of it. Outside the vault, it writes one small lock file per running note, in
`~/.config/vaultore/locks` (`%APPDATA%\vaultore\locks` on Windows), so that Obsidian and the
command-line runner never run one note at the same time; the file is removed when the run
ends. For each scheduled run it writes a small record in `~/.config/vaultore/slots`
(`%APPDATA%\vaultore\slots`), so that one occurrence of a schedule runs once in either runner,
kept for 30 days at most (the "Scheduled-run history" setting shortens it). The "Late after"
setting, shared by both runners, is kept in `~/.config/vaultore/settings.json`
(`%APPDATA%\vaultore\settings.json`). Your consent is kept there too, never in the vault, so
that sync cannot grant it: "Run scheduled workflows" and the notes you approved to run on
schedule, with their permissions, in `schedules.json`; your answers to notes' permission
requests in `answers.json` (or, when you choose not to share them between Obsidian and the
command line, `answers-obsidian.json` and `answers-cli.json`). While `vaultore agent` runs a vault, it holds a lock file in
`agents/`. It also looks for the engine's command-line tool in the directories on your `PATH` and in fixed
install locations (macOS: `/usr/local/bin`, `/opt/homebrew/bin`,
`/Applications/Docker.app/Contents/Resources/bin/docker`; Linux: `/usr/bin`; Windows: the
Docker Desktop and Podman folders under `C:\Program Files`), and starts it. The engine mounts
the vault folder into containers as the workflow's permissions allow; what the engine itself
reads, such as its own configuration and image store, is the engine's business.

## Installation

- **From the community plugin directory:** **Settings → Community plugins → Browse**,
  search for "VaultOre", install and enable
  ([listing](https://community.obsidian.md/plugins/vaultore)).
- **From a release:** download `main.js`, `manifest.json` and `styles.css` from a
  [release](https://github.com/cronai-labs/vaultore/releases) into
  `<your vault>/.obsidian/plugins/vaultore/`, then enable VaultOre under **Settings →
  Community plugins**.
- **From source:**

  ```bash
  git clone https://github.com/cronai-labs/vaultore.git
  cd vaultore
  bun install
  bun run build
  bun run obsidian:package   # writes packages/obsidian/package/vaultore/
  ```

  Copy `packages/obsidian/package/vaultore/` into `<your vault>/.obsidian/plugins/` and enable
  the plugin.

Then open **Settings → VaultOre**, pick your container engine, and, for AI cells, select the
secret that holds your API key.

## Using VaultOre

Open a workflow note (frontmatter `ore: true`) and run **VaultOre: Run all cells** from the
command palette. The commands, the cell types (`ore:ts`, `ore:shell`, `ore:ai`) and every
setting: [docs/plugin.md](docs/plugin.md). Running notes on a schedule, in Obsidian or with
`vaultore agent`: [docs/scheduling.md](docs/scheduling.md).

## Security Model

**Permissions** are declared per workflow in frontmatter, each `allow`, `deny` or `ask`:
`network` (for container cells; AI cells need it), `vaultRead` (the vault mounted into
containers, and `{{note:}}`), `vaultWrite` (its folders writable) and `buildNetwork` (reserved).
Unless a note says otherwise, only `vaultRead` is allowed; the
[permissions spec](specs/permissions-spec.md#21-defaults) holds the defaults and what each
one controls.

**The mount enforces them.** A container cell sees the vault read-only, the vault with its
folders read-write, only its own run directory, or nothing, depending on `vaultRead` and
`vaultWrite`. The vault's top level stays read-only: a cell writes a top-level note only
through `vault.write`. Obsidian's config folder (`.obsidian/`, or the folder Obsidian is set to
use instead), which holds the plugin and its settings, and `.vaultore/`, which holds the CLI's
settings, are hidden from every cell and never writable; so is VaultOre's own folder
(`~/.config/vaultore`) in a vault that holds it, such as a vault at your home folder. On macOS
and Windows a cell can still read them under another spelling of their names (`.Obsidian`),
since those file systems ignore letter case. What tools on your computer act on, `.git`,
`.claude`, `.vscode` and `.envrc` at the vault's top level, is read-only to cells even with
`vaultWrite`.

**AI cells run no code.** An `ore:ai` cell is one request to your provider, made by the plugin
or the CLI, with no tools; its answer is text, written into a fenced block of its output note.
A later TS cell gets it as data (`cell(id)`) and acts on it with its own note's permissions.

**Containers are hardened** on every engine: read-only root filesystem, a `noexec` `/tmp`, no
Linux capabilities, a non-root user, no network unless granted, and memory and CPU limits.
Docker, Podman and Colima also get `no-new-privileges` and a limit of 256 processes, which
Apple's `container` cannot express (it runs each container in its own VM). Exact flags per
engine: [sandbox spec](specs/sandbox-spec.md) and permissions spec §4.

**`ask` is asked once per content.** The decision is stored for that note and bound to a hash
of its frontmatter and cells; when either changes, including through sync, you are asked
again. A permission set to `allow` or `deny` in the note is applied without a prompt.

**Scheduling needs consent**, off by default, per note and schedule ([Scheduling](docs/scheduling.md)).

**API keys** live in Obsidian's secret storage. VaultOre's settings hold only the name of the
secret you selected, never the key, and the plugin never writes to the secret storage. Keys
are used for the provider request only, not passed to containers.

## Known Limitations

- **Colima with sshfs file sharing** can show a container a stale, cut-off copy of a file
  written a moment earlier ([#124](https://github.com/cronai-labs/vaultore/issues/124)).
  `vault.write` cannot save such a copy: the host applies it only if the note is still what
  the cell read, and otherwise fails the cell and writes nothing, so run it again. A cell that
  only reads still sees the stale copy, and shell cells and raw writes to `/workspace`
  (`Bun.write`, `node:fs`) get no such check. Use virtiofs:
  `colima start --vm-type vz --mount-type virtiofs`.
- **Symbolic links are not followed out of the vault** by anything VaultOre reads or writes on
  the host (`vault.write`, `{{note:}}`, output files, the workflow note), and a link as the last
  component of a path is refused wherever it points. A workflow in a folder linked from outside
  the vault therefore cannot run.
- **Several computers on one synced vault** each run a scheduled note; let one schedule
  ([above](docs/scheduling.md#several-computers-one-synced-vault)). The same holds for several accounts on one
  computer and for a vault on a network drive ([#287](https://github.com/cronai-labs/vaultore/issues/287)).
- **The Apple `container` engine** is covered by unit tests only, not yet by runs against a
  real installation.

## Command-Line Interface

The command-line runner, `@cronai/vaultore`, runs the same workflows without Obsidian, on any
folder of Markdown. It needs Node.js 20 or later and, like the plugin, a container engine for
TypeScript and shell cells:

```bash
npm install -g @cronai/vaultore
vaultore run <workflow.md>
```

Every command and option, its settings, the agent that runs scheduled notes, and building it
from a checkout: [docs/cli.md](docs/cli.md). Where it keeps its state, upgrading and
uninstalling it: [docs/state.md](docs/state.md).

## Documentation

- [The Obsidian plugin](docs/plugin.md): commands, cells, settings
- [Scheduling](docs/scheduling.md): running notes on a schedule, in Obsidian or with the agent
- [The command-line runner](docs/cli.md): every command and option, settings, the agent
- [What VaultOre keeps](docs/state.md): its files in and outside the vault, upgrading, uninstalling
- [Ore specification](https://github.com/cronai-labs/ore-spec): the format itself
- [Ore implementation](specs/ore-implementation.md): what VaultOre decides and adds on top of the format
- [Permissions spec](specs/permissions-spec.md): permissions, mounts, stored decisions
- [Sandbox spec](specs/sandbox-spec.md): container engines and hardening
- [Schedule record spec](specs/schedule-record-spec.md): one run per scheduled occurrence, missed runs
- [Roadmap](docs/roadmap.md): what exists, what is next
- [All documentation](docs/README.md)

## Feedback

**Tell us how you use VaultOre.** VaultOre collects no usage data, so we only know what you tell us. Write to support@cronai.de: what did you last run, or want to run? How did you do it before? Where did you get stuck? One line is enough, and "I installed it and never ran a note" helps too.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for setup, conventions and the release process, and the
[plugin development quickstart](docs/quickstart-plugin-dev.md) for running a dev build.

## License

MIT © [CronAI UG](https://cronai.de)
