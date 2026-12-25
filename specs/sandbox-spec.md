# Sandbox Integration Specification

> **Version:** 0.1.0 (draft)
> **Status:** describes the code: cells run in OCI containers. Tiers that would run cells
> without a container engine are a design, not built: [sandbox tiers](../docs/design/sandbox-tiers.md).

Every TS and shell cell runs in a container. **Cells never get a capability the workflow's permissions
did not grant**; when the engine cannot enforce a permission, execution fails closed with a
clear error.

## Containers

Full-machine isolation via lightweight VMs or namespaces. Required for
`ore:shell` (arbitrary binaries) and any cell needing a real Linux userland.

`ore:ts` and `ore:shell` cells both run in the workflow's `runtime.image`
(default `oven/bun:1-alpine`, whose busybox provides `sh`). A workflow that
sets a custom image gets it for every container cell, so that image must
provide `sh` (shell cells run `sh -lc`) and, for `ore:ts`, `bun`.

| Engine | Platform | Isolation | Network deny | Hardening | Notes |
|--------|----------|-----------|--------------|-----------|-------|
| Docker | all | namespaces / VM | `--network=none` | full | Reference engine |
| Podman | all | namespaces / VM | `--network=none` | full | Rootless engines map the container uid to a subordinate uid (permissions-spec §4.2) |
| Colima | macOS | VM | `--network=none` | full | Uses the docker CLI |
| Apple `container` | macOS 26+, Apple silicon | per-container micro-VM | `--network none` | partial: no `no-new-privileges`, no pids limit | Each container boots its own VM. `--network none` (apple/container #739, CLI 0.6.0+) attaches no network. VaultOre never uses an `--internal` network for this: those still allow outbound TCP (apple/container #2062). Probed only on macOS. Unit-tested on the emitted arguments only. |

"Full" hardening is `--read-only` with a tmpfs `/tmp`, `--cap-drop=ALL`,
`--security-opt=no-new-privileges`, `--pids-limit=256` and a non-root `--user`;
Apple `container` gets all but the two its CLI lacks. The exact flags per engine
are in `permissions-spec.md` §4.1.

Windows guidance: Docker Desktop (WSL2 backend), Docker Engine installed
inside a WSL2 distro, or Podman. On Windows the Apple engine is never probed,
and cells run as `65534:65534` because there are no POSIX ids
(permissions-spec §4.2).
