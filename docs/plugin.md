# The Obsidian plugin

How to use VaultOre in Obsidian: its commands, the cells a workflow note holds, and its settings. Scheduling notes: [scheduling.md](scheduling.md). The command-line runner: [cli.md](cli.md).

## Commands

All but the first are offered only on workflow notes (frontmatter `ore: true`). No hotkeys are
set; assign them under **Settings → Hotkeys**.

| Command | What it does |
|---------|--------------|
| **Create example note** | Creates `VaultOre example.md` where your new notes go and opens it; opens the existing one if there is one. Also a button at the top of the settings |
| **Run all cells** | Runs every cell of the note, in dependency order |
| **Run cell** | Runs the cell under the cursor and the cells it depends on |
| **Run cell only (skip dependencies)** | Runs the cell under the cursor, with its dependencies' last outputs |
| **Forget permission answers for this note** | Forgets your answers to the note's `ask` permissions, so that the next run asks again (CLI: `vaultore permissions forget`) |

## Cells

| Cell | Runs | Notes |
|------|------|-------|
| ` ```ore:ts ` | TypeScript on Bun, in a container | The last expression is the output. `cell("id")` reads another cell's output; `vault.read`, `vault.write`, `vault.exists`, `vault.mkdirp` work on notes; `vault.write` is applied after the cell, only if the notes it read are unchanged |
| ` ```ore:shell ` | `sh` in a container | stdout is the output |
| ` ```ore:ai ` | One request to your AI provider | `{{cellId}}` inserts an output, `{{note:Path/To/Note.md}}` a note. Needs `network: allow` |

Both container cells use the workflow's `runtime.image` (default `oven/bun:1-alpine`). The
[Ore specification](https://github.com/cronai-labs/ore-spec) defines the format, including
cell attributes (`depends`, `timeout`, `model`, `temperature`, `maxTokens`) and the output
files; [VaultOre's implementation](../specs/ore-implementation.md) adds what VaultOre decides on
top of it.

## Settings

| Setting | Default | |
|---------|---------|---|
| Default provider | OpenAI | OpenAI or Anthropic, for every `ore:ai` cell |
| Default model | `gpt-5-mini` | Used when a cell sets no `model=`. Clearing the field sets the current provider's default (`claude-haiku-5-5` for Anthropic); switching the provider does the same while the field holds the old provider's default |
| Temperature | provider default | 0 to 2 |
| Max tokens | 800 | A number above 0 |
| AI request timeout | 120 seconds | A number of seconds above 0 |
| Default runtime engine | Docker | A workflow's `runtime.engine` overrides it |
| Output folder | `_vaultore` | Where run outputs are written |
| Share permission answers with vaultore | on | Whether an answer to a note's permission request, given in Obsidian or with `vaultore run`, counts in both; off, each keeps its own. One value for your account on this computer (`vaultore permissions share`) |
| OpenAI API key, Anthropic API key | none | The name of a secret in Obsidian's secret storage |
| Scheduled-run history | 30 days | How long what each scheduled run came to is kept, 0 to 30 days; 0 keeps each for a day only |
| Late after | 2 minutes | How late a scheduled run may start and still run, 2 to 60 minutes; later, it is listed under "Missed runs". One value for your account on this computer, shared with `vaultore agent`, not stored in the vault |
| Run scheduled workflows | off | See [Scheduling](scheduling.md) |

The settings start with two buttons: one creates the example note, one opens your mail app to
tell us what you use VaultOre for. The plugin sends nothing itself.

A number field left blank takes its default; a value out of range is refused, and the field
says what it takes.

## With the Templater plugin

Templater's setting **Trigger Templater on new file creation** (off by default) runs the commands it
finds in every new note, in code blocks too. A cell's output can hold text from elsewhere, such as a
web page or a model's answer:

- **Output notes** (in `_vaultore/runs/`, and a cell's list of files): VaultOre writes `<%`, which
  starts a Templater command, as `< %`, so Templater finds none there. The cell's JSON file keeps the
  exact text. Output notes of VaultOre 0.5.4 and earlier stay as they were written; Templater acts on
  a note when it is created, which includes one that arrives through sync.
- **Notes your cells write** (with `vaultWrite: allow`) are not changed. If the setting is on, add the
  folders your workflows write to under Templater's **Excluded folders**.

## When a run fails

**`Container runtime "docker" is not available: …`**
No cell ran, because the container engine did not answer. The message says whether the note or
the settings chose the engine, which engines were detected, and what to do next. After a run you
started yourself it stays until you dismiss it.

**`ts cell timed out after 60s`, on a first run**
The engine downloads the image (`oven/bun:1-alpine`, about 80 MB, or the workflow's
`runtime.image`) when a cell first needs it, and that time counts towards the cell's limit. With
Docker, Colima and Podman the message says when this happened. Download the image first, for
example with `docker pull oven/bun:1-alpine`, then run the note again.

**`No secret selected for "OpenAI API key"`** (or Anthropic)
Select a secret under **Settings → VaultOre → API keys**. Only `ore:ai` cells need one.

**`AI cells require network permission`**
Add `network: allow` under `permissions:` in the note's frontmatter, after reading what the note sends.
