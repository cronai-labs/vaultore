# CronAI cloud execution

> **Status:** a design, not built. The manifest it starts from is implemented:
> [CronAI handover spec](../../specs/cronai-handover-spec.md).

## Execution Model

```
┌────────────── local ──────────────┐      ┌───────────── CronAI ─────────────┐
│ vault (git)                       │ sync │ vault replica (git)              │
│  ├─ Workflows/daily-summary.md ───┼─────►│  ├─ Workflows/daily-summary.md   │
│  └─ .vaultore/config.json         │      │  └─ .vaultore/config.json        │
│                                   │      │                                  │
│ vaultore schedules export ────────┼─────►│ scheduler registers cron jobs    │
│        (manifest)                 │      │   └─ fires: vaultore run <path>  │
│                                   │◄─────┤ outputs committed back to vault  │
└───────────────────────────────────┘ sync └──────────────────────────────────┘
```

1. The vault is synced to CronAI (git remote is the reference mechanism;
   outputs flow back as commits, so run results appear in Obsidian like
   any other sync).
2. CronAI ingests the manifest and registers one cron job per entry.
3. At fire time the runner executes `vaultore run <path> --vault <replica>`
   with the pinned container runtime — the **same headless CLI** users run
   locally, so local and cloud behavior are identical by construction.
4. Before running, the runner recomputes the note's SHA-256:
   - **match** → run
   - **mismatch** → the note changed since export; the runner re-reads
     `schedule` from the note. If the schedule changed, it re-registers and
     skips this fire; otherwise it runs the current content. (The manifest
     hands over *which notes are scheduled*, not a frozen snapshot.)

## Ownership — Avoiding Double Execution

Exactly one scheduler should own a workflow. On successful ingest, CronAI
writes `.vaultore/handover.json` into the vault:

```json
{
  "format": "vaultore.handover",
  "version": "0.1",
  "owner": "cronai",
  "acceptedAt": "2026-07-21T12:05:00.000Z",
  "workflows": ["Workflows/daily-summary.md"]
}
```

Local schedulers (plugin and `vaultore agent`) must skip registering any
path listed in a handover file with `owner: cronai`. Deleting the file —
or removing a path from it — returns ownership to local scheduling on the
next rescan. *(Not built: neither the plugin nor `vaultore agent` reads
`handover.json` yet. Until they do, stop local scheduling of a handed-over
note yourself: withdraw its approval in the plugin, and
`vaultore schedules revoke <note.md>` for the agent.)*

## Permission Semantics in the Cloud

- Cloud runs are non-interactive: any permission still at `ask` resolves
  to **deny** (same fail-closed rule as `vaultore run` without `--yes`).
- Answers to `ask` permissions are kept for the account on the computer that
  gave them, outside the vault, bound to a hash of the note's frontmatter and
  cells (permissions-spec §5.3). A cloud runner has none of them. How a user
  grants a cloud run is open: signed answers from a computer the runner
  trusts are one way (#305).
- CronAI must never widen a permission beyond what the note's frontmatter
  requests.
