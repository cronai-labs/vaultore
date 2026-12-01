# Scheduling

```yaml
---
ore: true
name: Daily Summary
schedule: "0 18 * * *"   # every day at 18:00, local time
---
```

Nothing runs on a schedule until you opt in. **Settings → VaultOre → Scheduled workflows**
lists every note with a schedule, with its next run or why the schedule is invalid. For each note you choose who runs it on this computer: **Off**, **In Obsidian**, or **By the agent** (`vaultore agent`, [the command-line runner](cli.md)). A note runs in one of them, never in both. For the notes run in Obsidian, turn on
**Run scheduled workflows**. An approval covers the note's path, its content and its permissions: an edit, a renamed note, or a note that arrives through sync is listed but does not run until you approve it again. **What an approval covers** can be set to *Narrow* for Obsidian: then only a change of the schedule or the permissions stops a note, and edited cells run unreviewed; `vaultore agent` is always strict. A row for `vaultore agent` says whether an agent runs this vault, and Obsidian tells you once when notes are handed to an agent that does not. The switch and your approvals
belong to your account on this computer: they are kept outside the vault, in your account's folder, so sync carries them nowhere and another account does not share them. Earlier releases kept them in the plugin's settings, which sync carries; after upgrading from one, scheduling is off on each computer until you turn it on there and approve your notes again, and the plugin says so once on each computer where it was on. Scheduled runs happen only while
Obsidian is open; `vaultore agent` runs them without Obsidian ([Command-Line
Interface](../README.md#command-line-interface)).

What holds for both runners:

- **Scheduled runs ask nothing.** When you approve a note, you answer each `ask` permission for its scheduled runs; they, and catch-ups, run with exactly the permissions approved, and never use answers you gave when running the note yourself. Approving again after an edit asks only about what changed: an edited cell needs one click, a new `ask` needs only its answer. Each run's `run.json` says how it was started and where each permission came from ([unattended permissions](../specs/permissions-spec.md#63-unattended-permissions)).
- **Each occurrence runs at most once**, in Obsidian or in `vaultore agent`, whichever claims
  it first; the other names who did. What each one came to is kept for 30 days at most
  ("Scheduled-run history", `vaultore agent --keep-days`); `vaultore schedules log` shows it.
- **An occurrence no runner fired is a missed run**: the computer slept, or nothing was running.
  It is recorded when a runner looks again and said once (Obsidian as a notice, the agent on
  stderr). Catch it up, one run for all the missed occurrences, or dismiss it: "Catch up" and
  "Dismiss" under **Missed runs** in the settings, or `vaultore schedules catch-up | dismiss
  <note.md>`. A failed catch-up is not retried. A note Obsidian runs is caught up only while
  "Run scheduled workflows" is on.
- **Late is more than two minutes**: an occurrence that would start later than that, because the
  computer was asleep at its time, is not run but listed as missed. "Late after" (2 to 60
  minutes) changes that for the computer, for both runners; `vaultore schedules late-after`
  is the same setting.

The model, its states and its limits: [schedule record spec](../specs/schedule-record-spec.md).

## Several computers, one synced vault

Each computer schedules on its own: **Run scheduled workflows**, the approvals and who runs each note,
the record that lets an occurrence run once, the run locks and "Late after" are kept per
computer, outside the vault. Two computers on which a note is approved each run it.

Strictly, they are kept per account: each account on a computer has its own. Two accounts that
open the same vault folder, and computers that share one on a network drive, are like two
computers, except that they run at the same moment into the same files, and a note one of them
runs is not refused to the other. A vault opened through a symbolic link is the same vault: both
paths share the approvals, the record and the locks. Running once beyond one account:
[#287](https://github.com/cronai-labs/vaultore/issues/287).

What sync carries depends on your sync. iCloud, Nextcloud, Syncthing and Obsidian Sync with
plugin settings on carry `.obsidian/plugins/vaultore/data.json`, which holds the plugin's other
settings. Your answers to a note's permission requests are kept for your account on each computer, outside the vault, so a note that arrives through sync asks again on each computer; carrying answers between computers you trust is planned ([#305](https://github.com/cronai-labs/vaultore/issues/305)). Run records and the result callouts
in notes travel with the vault, so two computers write into the same notes.

**Let one computer schedule:** approve the note there only, in Obsidian or for the agent.
Sync cannot keep two computers from both running a note: each would take a lock or a lease in
its own copy and learn of the other only after both had run. That needs one service all
computers ask, which is what [CronAI](../specs/cronai-handover-spec.md) is for. A warning when a
note runs on two computers: [#274](https://github.com/cronai-labs/vaultore/issues/274).
