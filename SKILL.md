---
name: ssd-wear-guard
description: Auto-enforced guardrails that prevent SSD wear from unbounded AI-agent writes. The agent MUST run guard.mjs automatically before/after heavy write tasks.
---

# SSD Wear Guard — Auto-Enforced Policy

This skill installs mandatory guardrails. The agent MUST follow these rules AUTOMATICALLY without user prompting.

## MANDATORY AGENT BEHAVIOR

### Before ANY task that may write heavily (build, install, generate, test, server, copy large dirs):
1. Run: `node scripts/guard.mjs pre`
2. If exit code === 2 (free space below stop threshold, default 15 GB): STOP. Tell user:  
   `SSD space critically low (<15 GB free). Cannot proceed safely.`  
   Ask for confirmation to continue.
3. If exit code === 1 (free space below warn threshold, default 20 GB): WARN user:  
   `SSD space low (<20 GB free). Proceeding with caution.`  
   Then continue.
4. Baseline is now captured.

### During the task:
- Use timeouts for all long-running commands (default 5 minutes unless user specifies otherwise).
- Do NOT start unbounded watchers, dev servers, or test loops unless explicitly asked.
- Do NOT let log files grow without rotation/truncation.
- Keep work in ONE working directory. Avoid full project copies.
- **After each significant write (install, build, generate, log flush): call `node scripts/guard.mjs record <bytes> <label>`**
- **When starting any long-running process (dev server, watcher, test loop, background build): call `node scripts/guard.mjs track <id> [label]`**

### After the task completes (or before handing control back to user):
1. **Close all tracked processes**: for each id still open, run `node scripts/guard.mjs close <id>` (the agent knows the PIDs it started; stop the process, then close it in the tracker).
2. Run: `node scripts/guard.mjs post`
3. After `post`, record any writes not yet logged:
   - `node scripts/guard.mjs record <bytes> <label>` (e.g., after npm install, build output, dataset generation, log flush)
4. If exit code === 1 (growth ≥ 500 MB or large log files found): REPORT to user:
   - `⚠️ Write spike detected: X MB written this session.`
   - List large log/data files found.
   - Suggest cleanup.
5. If exit code === 2: WARN `SSD now critically low after this task.`
6. Run: `node scripts/guard.mjs check`
7. If exit code === 2: WARN `SSD now critically low after this task.`

### Heavy operations requiring explicit user confirmation BEFORE starting:
- Installing large dependency trees (`npm install`, `pip install`, `cargo build`, etc.)
- Copying/moving directories > 100 MB
- Running continuous servers, watchers, or test loops
- Generating datasets, logs, or artifacts > 100 MB
- Deleting caches, `node_modules`, build outputs
- Any command estimated to write > 500 MB

## TOOL REFERENCE (agent MUST call these)

| Command | When | Exit codes |
|---------|------|------------|
| `node scripts/guard.mjs pre` | Before heavy-write task | 0=ok, 1=warn, 2=block (disk below stop threshold) |
| `node scripts/guard.mjs post` | After heavy-write task | 0=ok, 1=warn (spike/large files/open processes/no baseline), 2=block (budget/disk) |
| `node scripts/guard.mjs check` | Quick gate anytime | 0=ok, 1=warn, 2=block |
| `node scripts/guard.mjs scan` | One-off inspection | 0=ok |
| `node scripts/guard.mjs record <bytes> <label>` | After each significant write | 0=ok, 1=invalid usage, 2=budget exceeded |
| `node scripts/guard.mjs reset` | Clear recorded writes for this working dir (all tasks, or one with `--task <name>`) | 0=ok |
| `node scripts/guard.mjs track <id> [label]` | Register a long-running process (server, watcher, test loop) when starting it | 0=ok |
| `node scripts/guard.mjs close <id>` | Mark a tracked process as stopped | 0=ok, 1=unknown id |
| `node scripts/guard.mjs report` | Full session audit report (console + optional `--out <file>` export) | 0=ok, 1=warn/open tracked processes/export error, 2=budget exceeded / disk stop |
| `node scripts/guard.mjs plan` | List cleanable cache/build/log files + reclaimable size (dry-run) | 0=ok |
| `node scripts/guard.mjs clean [--yes]` | Delete cleanable files. Dry-run by default; `--yes` executes | 0=ok, 1=some deletions failed |

### Write Budget (Layer 2)

Each session tracks cumulative write volume against a per-task-type budget:

| Task type | Default budget | Override flag |
|-----------|---------------|---------------|
| build | 500 MB | `--task build` |
| install | 300 MB | `--task install` |
| log | 200 MB | `--task log` |
| data | 1000 MB | `--task data` |
| test | 300 MB | `--task test` |
| default | 500 MB | `--task default` |

- **Record writes**: after each significant write, run `node scripts/guard.mjs record <bytes> <label>`
- **Budget check**: `post` automatically includes budget status; if exceeded → exit 2
- **Active task**: `--task <name>` sticks for the rest of the session so `record`/`post`/`report` agree on the same budget. `pre` without `--task` starts a fresh session (ignores a stale active task and infers one from folder markers).
- **Budget override**: `--budgetMB <n>` overrides the budget for that single invocation only (not persisted in state)
- **Cumulative accounting**: `usedMB` covers every recorded write; the per-event `writes` list keeps the most recent 200 events
- **State file**: `ssd-guard-budget-<hash>-<task>.json` in tmpdir, one per (ROOT, task) pair
- **Start fresh**: `node scripts/guard.mjs reset` clears every task's recorded writes for this working directory (or `reset --task <name>` for one task); state persists in tmpdir across sessions otherwise
- **Carry-over detection**: `pre` shows leftover budget for the active task type and recommends `reset`

### Process Sentinel (Layer 3)

Long-running processes (dev servers, watchers, test loops, background builds) are the
single biggest source of uncontrolled SSD wear — they keep writing while you forget they
exist. This skill tracks them so nothing leaks:

- **Track** — when the agent starts a long-running process, it MUST call
  `node scripts/guard.mjs track <id> [label]` immediately (e.g. `track dev-1 "vite dev server"`).
- **Close** — when the process is stopped, call `node scripts/guard.mjs close <id>`.
- **Post gate** — `post` and `report` list every still-open tracked process (exit 1 if any
  remain). The agent MUST close all tracked processes before handing control back to the user.
- The state file is `ssd-guard-procs-<hash>.json` in tmpdir (one per working directory).
  It is NOT auto-cleared: if a tracked process outlives the session, it keeps showing up in
  `post` until closed or the tmpdir is wiped.
- **No auto-kill**: this skill records intent, it does not terminate processes. Killing is
  left to the agent (which knows the PID) or the user — auto-kill from a guardrail would be
  dangerous and platform-specific.

## CONFIGURATION (agent may pass flags)

- `--dir <path>` — working directory (default: cwd)
- `--task <name>` — task type for write budget tracking (default: auto-inferred, fallback `default`)
- `--budgetMB <n>` — override the write budget for this invocation (default: per-task-type budget)
- `--warnGB <n>` — warn threshold GB (default 20)
- `--stopGB <n>` — stop threshold GB (default 15)
- `--bigFileMB <n>` — flag individual log/data files ≥ MB (default 100)
- `--suspiciousMB <n>` — flag session growth ≥ MB (default 500)
- `--maxFiles <n>` — scan cap (default 200000)
- `--skip "a,b,c"` — dirs to skip (default: node_modules,.git,dist,build,.next,__pycache__,.venv,.cache; passing `--skip` replaces the default list)
- `--out <path>` — export the `report` output to a JSON file (Layer 4); parent directory must exist

Flags are validated before running: unknown flags, invalid numbers, an unknown `--task`, or a missing working directory exit 1 with a single `ERROR:` line.

## SESSION AUDITOR (Layer 4)

Run `node scripts/guard.mjs report` at the end of a heavy-write session (or instead of `post`
when you want a structured artifact):

- Prints a full audit: disk status, baseline vs now, session growth, write budget with per-event
  breakdown (most recent 200 events; `usedMB` is cumulative), large log/data files, open processes,
  and top files by size.
- `--out <path>` also writes the same data as JSON (machine-readable) next to the console report.
  If the file cannot be written, the console report is still printed, `ERROR:` goes to stderr, and exit is `1`.
- Exit 2 if the write budget is exceeded or the disk is at stop status; exit 1 if the disk is at
  warn, any tracked processes are still open, or `--out` failed — so `report` is safe to use as a final gate.

The JSON schema (used by `--out`):
```json
{
  "generatedAt": "ISO timestamp",
  "root": "working directory",
  "disk":   { "freeGB": 0, "totalGB": 0, "status": "ok|warn|stop" },
  "baseline": { "totalBytes": 0, "at": "ISO" } | null,
  "now":    { "totalBytes": 0, "fileCount": 0, "truncated": false, "depthCapped": false },
  "growthBytes": 0,
  "writeBudget": {
    "task": "default", "usedMB": 0, "budgetMB": 0, "over": false,
    "startedAt": "ISO|null",
    "writes": [ { "bytes": 0, "label": "str", "at": "ISO" } ]
  },
  "openProcesses": [ { "id": "str", "label": "str", "openedAt": "ISO" } ],
  "largeFiles": [ { "path": "str", "bytes": 0 } ],
  "topFiles":   [ { "path": "str", "bytes": 0 } ]
}
```

## CLEANUP PLAYBOOK (Layer 5)

When disk is low, when the session ends, or when `post` flags large files, the agent can
offer cleanup:

- `node scripts/guard.mjs plan` — dry-run listing of cleanable items (cache dirs like
  `node_modules`/`.cache`/`dist`/`build`/`.next`/`__pycache__`, log files, temp/backup
  files) with per-item size and total reclaimable.
- `node scripts/guard.mjs clean` — dry-run (default). Shows exactly what would be deleted.
- `node scripts/guard.mjs clean --yes` — actually deletes the items.

Rules:
- **Always show the plan first** and get user confirmation before `clean --yes`. Deleting
  build output or caches can force a slow rebuild.
- The agent MUST ask the user before running `clean --yes` — this is a destructive action.
- Never auto-clean without the user seeing the plan.

## REPORTING FORMAT (agent MUST use after post)

```
## SSD Wear Guard Report
- Session growth: X MB
- Write budget (task: <type>): used Y MB / Z MB  [OK | EXCEEDED]
- Large files flagged: [list]
- Disk free: Y GB (status: ok/warn/stop)
- Active processes to stop: [list]
- Cleanup needed: [list]
```

## Agent compliance note

This skill is not advisory. The agent MUST execute `guard.mjs pre/post/check` automatically around every heavy-write task, MUST call `guard.mjs record <bytes> <label>` after each significant write (install, build output, dataset generation, log flush), MUST call `guard.mjs track/close` around every long-running process, and MUST run `guard.mjs plan` and ask the user before any `clean --yes`. Failure to do so violates the skill contract.
