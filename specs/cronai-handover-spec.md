# CronAI Schedule Handover Specification

> **Version:** 0.1.0
> **Status:** The export side is implemented (`vaultore schedules export`). The CronAI side and
> local schedulers honouring `.vaultore/handover.json` are not built.

## Motivation

Scheduled workflows only fire while a local scheduler is alive — the
Obsidian plugin (while the app is open) or `vaultore agent` (while the
daemon runs). True "every Monday at 9am" automation needs an always-on
executor. This spec defines the **handover contract** between local
VaultOre and CronAI infrastructure so scheduled jobs can migrate to the
cloud without changing a single workflow note.

The workflow note stays the source of truth. The handover manifest is a
derived artifact — regenerate it any time, diff it, commit it.

## The Schedule Manifest

Produced by `vaultore schedules export` (also available programmatically
via `buildScheduleManifest()` in `packages/cli`, which is not published as a library).

```json
{
  "format": "vaultore.schedule-manifest",
  "version": "0.1",
  "generatedAt": "2026-07-21T12:00:00.000Z",
  "vault": { "root": "/path/to/vault", "name": "vault" },
  "workflows": [
    {
      "path": "Workflows/daily-summary.md",
      "name": "Daily Summary",
      "schedule": "0 18 * * *",
      "runtime": { "engine": "docker", "image": "oven/bun:1-alpine" },
      "permissions": { "network": "allow", "vaultWrite": "allow" },
      "contentSha256": "c9ef8a9e…"
    }
  ]
}
```

Field semantics:

| Field | Meaning |
|-------|---------|
| `format` / `version` | Manifest identity; consumers must reject unknown majors |
| `generatedAt` | Export time (ISO 8601) — staleness signal, not an expiry |
| `vault` | Where the manifest was generated; the cloud side maps this to its synced replica |
| `workflows[].path` | Vault-relative note path — the stable job identity |
| `workflows[].schedule` | Cron expression, verbatim from frontmatter |
| `workflows[].runtime` / `permissions` | Copied from frontmatter so the cloud runner can pre-validate capability requirements before accepting the job |
| `workflows[].contentSha256` | Hash of the note at export time, for drift detection |

**The manifest never contains secrets, cell code, or outputs.** It is safe
to commit and to transmit; the workflow content itself travels via vault
sync (see below), and API keys are injected by CronAI's secret store on
the runner.

## Cloud execution

How CronAI would run the exported workflows, who runs a note once it is handed over, and
what its permissions mean in the cloud: [CronAI cloud execution](../docs/design/cronai-cloud-execution.md),
a design, not built.

## Out of Scope

- Event triggers (file-change, webhook)
- Partial-cell scheduling
- Manifest signing (planned before any multi-tenant ingestion endpoint)
