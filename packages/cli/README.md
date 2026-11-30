# vaultore

The command-line runner of [VaultOre](https://github.com/cronai-labs/vaultore): it runs workflows written as Markdown notes, without Obsidian, on any folder of Markdown. A note holds TypeScript, shell and AI cells; `vaultore` runs them in order, each code cell in its own container, and writes every result back under the cell. The note format is Ore, an open format with its own [specification](https://github.com/cronai-labs/ore-spec).

> **vaultore runs code from your notes.** A workflow note starts containers through your container engine and can, if it declares the permissions, reach the network and change files in the folder it runs on. Only run workflows you have read and trust.

## Requirements

- Node.js 20 or later.
- A container engine, installed and running: [Docker](https://www.docker.com), [Podman](https://podman.io), [Colima](https://github.com/abiosoft/colima) (macOS) or [Apple `container`](https://github.com/apple/container) (macOS 26+, Apple silicon). Every run needs it.
- An OpenAI or Anthropic API key, only for `ore:ai` cells: `VAULTORE_OPENAI_APIKEY` or `VAULTORE_ANTHROPIC_APIKEY` (or `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`).

## Install

```bash
npm install -g @cronai/vaultore
vaultore --version
```

Or without installing: `npx @cronai/vaultore run <workflow.md>`. Each version is published from the repository's release workflow with a provenance statement, which `npm audit signatures` checks after an install.

## A first run

Save this as `hello.md` in an empty folder:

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

Then run it from that folder:

```bash
vaultore run hello.md
```

Each cell runs in a container, a callout with its result appears under it in `hello.md`, and the full output is stored under `_vaultore/`. This example needs no API key.

## Commands

```bash
vaultore run <workflow.md>     # run a workflow note, or one cell with --cell <id>
vaultore list                  # the workflow notes in a folder
vaultore agent                 # run approved notes on their cron schedule
vaultore schedules approve <workflow.md>   # approve a note for the agent
vaultore --help                # every command and option
```

`--vault <dir>` runs on another folder than the current one. The Obsidian plugin and this command share their approvals and answers in `~/.config/vaultore/`, so a vault can be used from both.

## Documentation

- [Command-line interface](https://github.com/cronai-labs/vaultore#command-line-interface): every command, scheduling, and where VaultOre keeps things.
- [Security model](https://github.com/cronai-labs/vaultore#security-model): containers, permissions, and what a note may do.
- [Changelog](https://github.com/cronai-labs/vaultore/blob/main/CHANGELOG.md).

## License

MIT
