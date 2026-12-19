# SSD Wear Guard

[![Node.js](https://img.shields.io/badge/node-%E2%89%A518.17-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen)](#requirements)
[![Layers](https://img.shields.io/badge/layers-5-blue)](#features)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey)](#requirements)

**Guardrails for AI agents that write to your SSD.** SSD Wear Guard limits unmanaged
agent writes — runaway logs, accumulating caches, repeated builds, large project copies,
and background processes that never stop — before they wear down your drive.

The skill is **auto-enforced**: an agent with this skill installed runs the checks,
write tracking, and end-of-session audit automatically. The user does not need to type
commands or remember the workflow.

```text
before heavy task  →  pre  ──►  capture baseline + disk gate
during task        →  record / track  ──►  write budget + process sentinel
after task         →  close → post → report
when disk is low   →  plan → (user confirms) → clean --yes
```

## Table of Contents

- [Why This Exists](#why-this-exists)
- [Features](#features)
- [Requirements](#requirements)
- [Installation](#installation)
- [Quick Start](#quick-start)
- [Command Reference](#command-reference)
- [Agent Workflow](#agent-workflow)
- [Write Budget](#write-budget)
- [Process Sentinel](#process-sentinel)
- [Session Auditor](#session-auditor)
- [Cleanup Playbook](#cleanup-playbook)
- [Exit Codes](#exit-codes)
- [Flags](#flags)
- [State Files](#state-files)
- [Repository Structure](#repository-structure)
- [Testing](#testing)
- [Risks Handled](#risks-handled)
- [Limitations](#limitations)

## Why This Exists

AI coding agents can generate gigabytes of disk writes in a single session without
anyone noticing: a watcher left running, an infinite log loop, a fresh `node_modules`
on every retry, or a dataset generated five times over. On a laptop with a small or
aging SSD, that directly burns write endurance and fills the drive.

SSD Wear Guard turns "please be careful with disk writes" into a concrete, enforceable
operating protocol with measurable budgets and an auditable trail.

## Features

Five layers, all implemented in a single zero-dependency Node.js CLI:

| Layer | Feature | Commands | What it does |
|-------|---------|----------|--------------|
| 1 | **Disk Guard** | `check`, `pre`, `post`, `scan` | Checks free space against warn/stop thresholds, captures a size baseline, measures session growth, and flags large log/data files. |
| 2 | **Write Budget** | `record`, `reset` | Tracks cumulative write volume against a per-task-type budget (build, install, log, data, test) and blocks when exceeded. |
| 3 | **Process Sentinel** | `track`, `close` | Registers long-running processes (dev servers, watchers, test loops) and reports any left open at handoff. |
| 4 | **Session Auditor** | `report` | Produces a structured end-of-session audit (disk, growth, budget events, open processes, top files) as console output or JSON. |
| 5 | **Cleanup Playbook** | `plan`, `clean` | Finds reclaimable caches, build output, logs, and temp files; deletes only after a dry-run plan and explicit `--yes`. |

## Requirements

- **Node.js 18.17 or newer** (uses `node:fs` `statfsSync`).
- **Zero external dependencies** — pure ESM (`.mjs`), no install step, no network access.
- Works on **Windows, macOS, and Linux**.
- The working directory to protect must be readable.

## Installation

### Clone the repository

```bash
# macOS / Linux
git clone https://github.com/mhmmd-naufl/ssd-wear-guard.git ~/.config/opencode/skills/ssd-wear-guard

# Windows (PowerShell)
git clone https://github.com/mhmmd-naufl/ssd-wear-guard.git "$HOME\.config\opencode\skills\ssd-wear-guard"
```

### Install locations by agent

Copy the skill folder (or clone it directly) into your agent's skill directory:

| Agent | Location |
|-------|----------|
| OpenCode (global) | `~/.config/opencode/skills/ssd-wear-guard/` |
| OpenCode (project) | `.opencode/skills/ssd-wear-guard/` |
| Claude Code | `~/.claude/skills/ssd-wear-guard/` |
| Cursor | `.cursor/rules/ssd-wear-guard.mdc` (contents of `SKILL.md`) |
| Cline | `.cline/skills/ssd-wear-guard/` |
| Windsurf | `.windsurf/skills/ssd-wear-guard/` |

For custom agents: inject `SKILL.md` into the system prompt and make
`scripts/guard.mjs` callable from the agent's shell.

## Quick Start

The agent runs these automatically. Run them manually only if you want to inspect
or test the tool yourself:

```bash
# Before a heavy task: capture baseline and check disk
node scripts/guard.mjs pre --task build

# During the task: log significant writes and long-running processes
node scripts/guard.mjs record 250000000 "npm install"
node scripts/guard.mjs track dev-1 "vite dev server"

# After the task: stop processes, close the tracker, run post-task checks
node scripts/guard.mjs close dev-1
node scripts/guard.mjs post

# End of session: full audit, optionally exported to JSON
node scripts/guard.mjs report --out ssd-audit.json

# When disk is low: review cleanup plan, then execute after user approval
node scripts/guard.mjs plan
node scripts/guard.mjs clean --yes
```

## Command Reference

All commands accept the shared [flags](#flags), e.g.
`node scripts/guard.mjs post --dir "C:\Projects\app" --suspiciousMB 1000`.

| Command | Layer | Description | Exit codes |
|---------|-------|-------------|------------|
| `check` | 1 | Quick gate: check free space vs thresholds only. | 0 ok, 1 warn, 2 stop |
| `pre` | 1 | Start a session: select task type, capture a baseline of working-directory size, check disk, show carry-over budget. Blocks below the stop threshold. | 0 ok, 1 warn, 2 stop |
| `post` | 1 | Compare against baseline, flag growth ≥ `--suspiciousMB`, flag large log/data files, show budget, list open processes. Warns if no baseline was captured. | 0 ok, 1 warn/spike/open processes/no baseline, 2 budget exceeded or disk stop |
| `scan` | 1 | One-off listing of top files and large log/data files. | 0 |
| `record <bytes> <label>` | 2 | Record a write event in the session budget. | 0 ok, 1 invalid usage, 2 budget exceeded |
| `reset` | 2 | Clear recorded writes for the working directory (all task types, or one with `--task <name>`). | 0 |
| `track <id> [label]` | 3 | Register a long-running process when starting it. | 0 |
| `close <id>` | 3 | Mark a tracked process as stopped. | 0 ok, 1 unknown id |
| `report` | 4 | Full session audit (console + optional `--out <file>` JSON). | 0 ok, 1 warn/open tracked processes/export error, 2 budget exceeded or disk stop |
| `plan` | 5 | Dry-run list of cleanable items with sizes and total reclaimable. | 0 |
| `clean [--yes]` | 5 | Delete cleanable items. Dry-run by default; `--yes` deletes. | 0 ok, 1 some deletions failed |

## Agent Workflow

`SKILL.md` defines the mandatory agent behavior:

1. **Before any heavy-write task** (build, install, generate, test, server, large copy):
   run `pre`. Exit `2` → stop and ask the user. Exit `1` → warn and continue.
2. **During the task:**
   - Call `record <bytes> <label>` after every significant write.
   - Call `track <id> [label]` when starting a long-running process.
   - Use timeouts; avoid unbounded watchers, servers, and test loops.
3. **After the task:** stop/close every tracked process, run `post`, then `check`.
   If exit `1` or `2`, report growth, large files, budget status, and cleanup options.
4. **Heavy operations require explicit user confirmation first:** large dependency
   installs, directory copies > 100 MB, continuous servers/watchers, generated
   artifacts > 100 MB, and anything estimated to write > 500 MB.
5. **Cleanup requires user approval:** always show `plan` and get confirmation before
   `clean --yes`.

A compact reporting template is included in `SKILL.md`; `checklist.md` contains the
full before/during/after checklist.

## Write Budget

Tracks cumulative write volume per session against a task-type budget:

| Task type | Default budget | How it is chosen |
|-----------|----------------|------------------|
| `build` | 500 MB | `--task build`, or auto-detected from `dist` / `build` / `node_modules` in the working directory |
| `install` | 300 MB | `--task install` |
| `log` | 200 MB | `--task log` |
| `data` | 1000 MB | `--task data` |
| `test` | 300 MB | `--task test` |
| `default` | 500 MB | fallback when no task type matches |

- **Active task:** `--task <name>` sticks for the rest of the session, so an
  explicit `--task install` on `record` is still seen by `post`/`report` without
  repeating the flag. `pre` without `--task` starts a fresh session: it ignores any
  stale active task and infers one from folder markers.
- **Record writes:** `node scripts/guard.mjs record <bytes> <label>` (e.g.
  `record 250000000 "npm install"`). Cumulative `usedMB` counts every recorded write;
  the per-event list in `report` keeps the most recent 200 events.
- **Budget check:** `post` and `report` show `used MB / budget MB`; exceeding the
  budget exits with code `2`.
- **Override:** `--budgetMB <n>` replaces the budget for that single invocation only
  (it is not saved into the session state).
- **Carry-over:** budget state persists in the OS temp directory across sessions.
  `pre` displays leftover usage for the active task and recommends `reset`.
- **Reset:** `node scripts/guard.mjs reset` clears every task's recorded writes for
  the working directory and the active task; `reset --task <name>` clears one task.

## Process Sentinel

Long-running processes (dev servers, watchers, test loops, background builds) keep
writing to disk after the agent forgets about them. The sentinel tracks intent so
nothing leaks:

- When a process starts: `node scripts/guard.mjs track dev-1 "vite dev server"`.
- When it stops: `node scripts/guard.mjs close dev-1`.
- `post` and `report` list every process still open; `post` exits `1` while any remain.
- **No auto-kill:** the skill only records and reports. Stopping the process is left
  to the agent (which knows the PID) or the user — safer and platform-independent.

## Session Auditor

`node scripts/guard.mjs report` prints a complete session audit and is safe to use as
a final gate (exit `2` if budget exceeded or disk at stop; exit `1` if disk is at
warn, any tracked processes remain open, or `--out` cannot be written). `--out <file>`
also exports the same data as JSON (parent directory must exist):

```json
{
  "generatedAt": "2026-12-19T08:00:00.000Z",
  "root": "C:\\Projects\\app",
  "disk": { "freeGB": 106.64, "totalGB": 255.95, "status": "ok" },
  "baseline": { "totalBytes": 47000, "at": "2026-12-19T07:40:00.000Z" },
  "now": { "totalBytes": 250047000, "fileCount": 1421, "truncated": false, "depthCapped": false },
  "growthBytes": 250000000,
  "writeBudget": {
    "task": "build",
    "usedMB": 250,
    "budgetMB": 500,
    "over": false,
    "startedAt": "2026-12-19T07:41:00.000Z",
    "writes": [
      { "bytes": 250000000, "label": "npm install", "at": "2026-12-19T07:42:00.000Z" }
    ]
  },
  "openProcesses": [
    { "id": "dev-1", "label": "vite dev server", "openedAt": "2026-12-19T07:43:00.000Z" }
  ],
  "largeFiles": [{ "path": "logs/server.log", "bytes": 120000000 }],
  "topFiles": [{ "path": "node_modules/pkg/index.js", "bytes": 1048576 }]
}
```

> `largeFiles` only lists `.log`, `.out`, `.nohup`, `.dump`, `.trace`, `.err` files
> (or files inside `log/` / `logs/` directories) at or above `--bigFileMB`.
> `topFiles` lists up to 15 largest files found by the scan.
> `writeBudget.writes` keeps the most recent 200 events; `usedMB` is cumulative and
> includes evicted events. `now.depthCapped` is `true` when the 40-level directory
> depth cap was hit.

## Cleanup Playbook

When disk is low or a session ends, the skill identifies reclaimable space and
deletes it only with explicit approval:

- `node scripts/guard.mjs plan` — dry-run listing of cleanable items with per-item
  size and total reclaimable.
- `node scripts/guard.mjs clean` — dry-run by default; shows what would be deleted.
- `node scripts/guard.mjs clean --yes` — actually deletes the items.

**Always show the plan and get user confirmation before `clean --yes`.** Deleting
build output or caches can force a slow rebuild.

Cleanable patterns:

- **Cache / build directories:** `node_modules`, `.cache`, `__pycache__`,
  `.pytest_cache`, `.mypy_cache`, `.ruff_cache`, `dist`, `build`, `.next`, `.turbo`,
  `.parcel-cache`, `.coverage`, `.nyc_output`.
- **Files:** `.log`, `.out`, `.nohup`, `.dump`, `.trace`, `.err`; `.eslintcache`;
  `.tmp` / `.temp`; `.bak` / `.backup`.

## Exit Codes

| Code | Meaning |
|------|---------|
| `0` | OK |
| `1` | Warning or invalid input — large growth, large log/data files, open tracked processes, free space below the warn threshold, no baseline captured on `post`, failed `report --out` export, possibly-failed cleanup deletions (`clean`), or invalid/missing CLI arguments and working directory |
| `2` | Block — free space below the stop threshold, or write budget exceeded |

## Flags

| Flag | Default | Description |
|------|---------|-------------|
| `--dir <path>` | current directory | Working directory to protect. |
| `--task <name>` | auto-inferred | Task type for the write budget: `build`, `install`, `log`, `data`, `test`, `default`. |
| `--budgetMB <n>` | per task type | Override the write budget for this invocation. |
| `--warnGB <n>` | `20` | Warn when free disk space is below this many GB. |
| `--stopGB <n>` | `15` | Stop/block when free disk space is below this many GB. |
| `--bigFileMB <n>` | `100` | Flag individual log/data files at or above this size in MB. |
| `--suspiciousMB <n>` | `500` | Flag session growth at or above this size in MB. |
| `--maxFiles <n>` | `200000` | Maximum files scanned per directory walk. |
| `--skip "a,b,c"` | `node_modules,.git,dist,build,.next,__pycache__,.venv,.cache` | Directory names to skip during scans. |
| `--out <path>` | — | Export the `report` JSON to a file. |
| `--yes` | off | Execute deletions with `clean` (otherwise dry-run). |

Flags are validated before the command runs: unknown flags, invalid numbers
(`--stopGB abc`, `--maxFiles 0`, `--budgetMB 0`), an unknown `--task`, or a missing
working directory exit `1` with a single `ERROR:` line on stderr. `--skip` replaces
the default skip list entirely — include the defaults explicitly if you still want
them skipped.

## State Files

All state lives in the OS temp directory (`os.tmpdir()`); nothing is written inside
your project.

| File | Scope | Contents |
|------|-------|----------|
| `ssd-guard-<hash>.json` | Working directory | Baseline size (`total`, `at`) captured by `pre`. |
| `ssd-guard-budget-<hash>-<task>.json` | Working directory + task | Write budget (`task`, `budgetMB`, `totalBytes`, `startedAt`, `writes[]`). |
| `ssd-guard-procs-<hash>.json` | Working directory | Tracked open processes (`id`, `label`, `at`). |
| `ssd-guard-active-<hash>.json` | Working directory | Active task type shared by `record`/`post`/`report`. |

`<hash>` is the first 8 hex characters of the SHA-1 of the resolved working
directory path. Corrupted or missing state files are treated as empty state and
never crash the CLI.

## Repository Structure

```text
ssd-wear-guard/
├── SKILL.md              # Auto-enforced agent policy + full tool contract
├── checklist.md          # Before / during / after checklist
├── scripts/
│   └── guard.mjs         # Zero-dependency CLI (all 5 layers)
├── tests/
│   └── guard.test.mjs    # Zero-dependency test suite (node:test)
└── README.md             # This file
```

## Testing

The repository ships a zero-dependency test suite using Node's built-in test runner
(not required at runtime and excluded from the Agensi upload zip):

```bash
node --test tests/
```

It covers threshold exit codes, CLI validation, baseline/growth checks, the 200-event
budget accounting, task stickiness, process sentinel, report JSON schema/export
errors, cleanup dry-run vs `--yes`, unicode/space paths, corrupted state recovery,
and the directory depth cap.

## Risks Handled

| Risk | How it is handled |
|------|-------------------|
| Runaway log loop | Flags large `.log`/`.out` files and session growth in `post`/`report`; `log` task budget (200 MB) |
| Cache / build accumulation | Disk thresholds, baseline comparison, cleanup `plan`/`clean` |
| Heavy writes on a nearly full SSD | `check`/`pre` gate blocks below the stop threshold (default 15 GB free) |
| Unbounded background processes | `track`/`close` sentinel; `post`/`report` exit `1` while any remain open |
| Repeated project copies / reinstalls | Agent rules: single working directory, avoid duplication, confirm large installs/copies |
| Silent over-writing | Per-task write budgets with per-event labels and JSON audit trail |

## Limitations

- This skill **minimizes risk**; it does not guarantee an SSD will not wear out and
  does not replace the drive's physical endurance limits (TBW).
- Detection uses file sizes and filesystem free space, not direct S.M.A.R.T. data —
  use CrystalDiskInfo (Windows) or `smartctl` (Linux/macOS) for drive health.
- The skill cannot stop processes the agent did not start or cannot access.
- Directory scans are capped at `--maxFiles` (default 200,000) to avoid slowing down
  on huge trees; when capped, outputs note `(capped)` / `truncated: true`.
- Disk thresholds are absolute GB values (`--warnGB`, default 20; `--stopGB`, default 15), not percentages. Set them to match your drive size.
- Directory traversal is capped at 40 levels deep and 200,000 files by default; when
  a cap is hit, `pre`/`post`/`scan` print a note and report JSON sets `truncated` /
  `depthCapped` accordingly. Symlinks are skipped to avoid loops and leaving the root.
