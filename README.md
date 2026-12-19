# SSD Wear Guard

[![Node](https://img.shields.io/badge/node-%E2%89%A518.17-3c873a?style=flat-square)](https://nodejs.org/)
[![Dependencies](https://img.shields.io/badge/dependencies-0-2ea44f?style=flat-square)](#requirements)
[![Layers](https://img.shields.io/badge/layers-5-4b5563?style=flat-square)](#layers)
[![License](https://img.shields.io/badge/license-MIT-2ea44f?style=flat-square)](LICENSE)

Guardrails for AI agents that write to your SSD. SSD Wear Guard limits runaway logs,
cache bloat, repeated builds, large copies, and background processes that never stop.

The agent runs these checks on its own once the skill is installed. The user does
not need to prompt it.

```text
pre  →  record / track  →  close  →  post  →  report  →  plan / clean
```

## Requirements

- Node.js 18.17+ (zero dependencies, pure ESM)
- Windows, macOS, or Linux
- A readable working directory to protect

## Install

```bash
# macOS / Linux
git clone https://github.com/mhmmd-naufl/ssd-wear-guard.git ~/.config/opencode/skills/ssd-wear-guard

# Windows (PowerShell)
git clone https://github.com/mhmmd-naufl/ssd-wear-guard.git "$HOME\.config\opencode\skills\ssd-wear-guard"
```

| Agent | Location |
|-------|----------|
| OpenCode (global / project) | `~/.config/opencode/skills/ssd-wear-guard/` · `.opencode/skills/ssd-wear-guard/` |
| Claude Code | `~/.claude/skills/ssd-wear-guard/` |
| Cursor | `.cursor/rules/ssd-wear-guard.mdc` (contents of `SKILL.md`) |
| Cline / Windsurf | `.cline/skills/ssd-wear-guard/` · `.windsurf/skills/ssd-wear-guard/` |

For custom agents: inject `SKILL.md` into the system prompt and expose `scripts/guard.mjs`.

## Layers

| Layer | Name | Commands | Purpose |
|-------|------|----------|---------|
| 1 | Disk Guard | `check` `pre` `post` `scan` | Free-space thresholds, baseline, session growth, large log detection |
| 2 | Write Budget | `record` `reset` | Cumulative write budget per task type |
| 3 | Process Sentinel | `track` `close` | Track long-running processes until closed |
| 4 | Session Auditor | `report` | Full session audit (console + JSON export) |
| 5 | Cleanup Playbook | `plan` `clean` | Dry-run cleanup plan; delete only after approval |

## Quick Start

The agent runs these on its own. Run them manually only to inspect or test:

```bash
node scripts/guard.mjs pre --task build
node scripts/guard.mjs record 250000000 "npm install"
node scripts/guard.mjs track dev-1 "vite dev server"

node scripts/guard.mjs close dev-1
node scripts/guard.mjs post

node scripts/guard.mjs report --out ssd-audit.json
node scripts/guard.mjs plan
# run `clean --yes` only after the user approves the plan
```

## Commands

| Command | Description |
|---------|-------------|
| `check` | Quick gate: disk space vs thresholds only |
| `pre` | Start a session: select task, capture baseline, check disk, show carry-over budget |
| `post` | Compare to baseline, flag growth and large logs, show budget and open processes |
| `scan` | One-off listing of top files and large log/data files |
| `record <bytes> <label>` | Record a significant write in the session budget |
| `reset` | Clear recorded writes for this directory (all tasks, or one with `--task <name>`) |
| `track <id> [label]` | Register a long-running process |
| `close <id>` | Mark a tracked process as stopped |
| `report` | Full session audit; `--out <file>` exports JSON |
| `plan` | Dry-run list of cleanable items and reclaimable size |
| `clean [--yes]` | Dry-run by default; `--yes` deletes cleanable items |

All commands accept shared flags, e.g. `post --dir "C:\Projects\app" --suspiciousMB 1000`.

## Exit Codes

| Code | Meaning |
|------|---------|
| `0` | OK |
| `1` | Warning or invalid input: growth spike, large files, open processes, disk warn, missing baseline on `post`, cleanup/export failure, bad flags |
| `2` | Block: disk below stop threshold, or write budget exceeded |

## Write Budget

| Task | Default | Task | Default |
|------|---------|------|---------|
| `build` | 500 MB | `data` | 1000 MB |
| `install` | 300 MB | `test` | 300 MB |
| `log` | 200 MB | `default` | 500 MB |

- `record <bytes> <label>` tracks cumulative writes; exceeding the budget exits `2`.
- `--task <name>` sticks for the rest of the session, so `record`, `post`, and `report`
  agree on the same budget. `pre` without `--task` starts fresh and infers the task
  from folder markers (`dist`, `build`, `node_modules` → `build`).
- `--budgetMB <n>` overrides the budget for one invocation only.
- `usedMB` is cumulative across all writes; `report` keeps the latest 200 event details.
- `pre` shows carry-over budget from earlier sessions. Run `reset` to start clean.
- All state lives in the OS temp directory (see State Files).

## Process Sentinel

- `track <id> [label]` when starting a dev server, watcher, test loop, or background build.
- `close <id>` when it stops.
- `post` and `report` list any process still open and exit `1` until they are closed.
- No auto-kill: the skill records intent; the agent or user stops the process.

## Session Auditor

```bash
node scripts/guard.mjs report --out ssd-audit.json
```

Prints disk status, baseline vs now, growth, budget events, open processes, large
logs, and top files. Exits `2` on budget/disk stop, `1` on warn, open processes, or
failed export.

```json
{
  "generatedAt": "2026-12-19T08:00:00.000Z",
  "root": "C:\\Projects\\app",
  "disk": { "freeGB": 106.64, "totalGB": 255.95, "status": "ok" },
  "baseline": { "totalBytes": 47000, "at": "2026-12-19T07:40:00.000Z" },
  "now": { "totalBytes": 250047000, "fileCount": 1421, "truncated": false, "depthCapped": false },
  "growthBytes": 250000000,
  "writeBudget": {
    "task": "build", "usedMB": 250, "budgetMB": 500, "over": false,
    "startedAt": "2026-12-19T07:41:00.000Z",
    "writes": [{ "bytes": 250000000, "label": "npm install", "at": "2026-12-19T07:42:00.000Z" }]
  },
  "openProcesses": [],
  "largeFiles": [{ "path": "logs/server.log", "bytes": 120000000 }],
  "topFiles": [{ "path": "node_modules/pkg/index.js", "bytes": 1048576 }]
}
```

## Cleanup Playbook

```bash
node scripts/guard.mjs plan        # review items and reclaimable size
node scripts/guard.mjs clean       # dry-run
node scripts/guard.mjs clean --yes # execute after user approval
```

Always show `plan` and get user confirmation before `clean --yes`.

Cleanable items: cache/build dirs (`node_modules`, `.cache`, `__pycache__`, `dist`,
`build`, `.next`, `.turbo`, etc.) and files (`.log`, `.out`, `.err`, `.tmp`, `.bak`,
`.eslintcache`). Symlinks and skipped dirs such as `.git` are never touched.

## Flags

| Flag | Default | Description |
|------|---------|-------------|
| `--dir <path>` | cwd | Working directory to protect |
| `--task <name>` | inferred | Task type: `build`, `install`, `log`, `data`, `test`, `default` |
| `--budgetMB <n>` | per task | Override write budget for one invocation |
| `--warnGB <n>` | `20` | Warn below this free space (GB) |
| `--stopGB <n>` | `15` | Block below this free space (GB) |
| `--bigFileMB <n>` | `100` | Flag log/data files at or above this size (MB) |
| `--suspiciousMB <n>` | `500` | Flag session growth at or above this size (MB) |
| `--maxFiles <n>` | `200000` | Maximum files scanned |
| `--skip "a,b,c"` | see below | Directory names to skip; replaces the default list |
| `--out <path>` | none | Export `report` JSON |
| `--yes` | off | Execute deletions with `clean` |

Default `--skip`: `node_modules,.git,dist,build,.next,__pycache__,.venv,.cache`.

Flags are validated before running: unknown flags, invalid numbers, unknown `--task`,
or a missing directory exit `1` with a single `ERROR:` line.

## State Files

All state is stored in `os.tmpdir()`; nothing is written into your project.

| File | Contents |
|------|----------|
| `ssd-guard-<hash>.json` | Baseline (`total`, `at`) |
| `ssd-guard-budget-<hash>-<task>.json` | Budget, cumulative bytes, recent write events |
| `ssd-guard-procs-<hash>.json` | Tracked open processes |
| `ssd-guard-active-<hash>.json` | Active task for the working directory |

`<hash>` is the first 8 hex characters of the SHA-1 of the resolved working directory.
Corrupted or missing state files are treated as empty and never crash the CLI.

## Testing

```bash
node --test tests/guard.test.mjs
```

Zero-dependency `node:test` suite covering thresholds, CLI validation, budget
accounting past 200 events, task stickiness, sentinel, report schema/export errors,
cleanup dry-run vs `--yes`, unicode/space paths, corrupted state, and depth cap.
The suite runs in GitHub Actions across Windows, macOS, and Linux (Node 18.17, 20, 22)
and is not required at runtime or included in the Agensi upload zip.

## Limitations

- Minimizes risk; it does not guarantee SSD endurance (TBW) and does not read
  S.M.A.R.T. data. Use CrystalDiskInfo or `smartctl` for drive health.
- Cannot stop processes it did not start.
- Scans are capped at 40 directory levels and 200,000 files by default; hits are noted
  in output and via `truncated` / `depthCapped` in report JSON.
- Disk thresholds are absolute GB values, not percentages. Set them for your drive.

## License

[MIT](LICENSE) © mhmmd-naufl
