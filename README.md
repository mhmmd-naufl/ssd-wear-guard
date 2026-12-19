# SSD Wear Guard

Guardrails for AI agents that **minimize risk of SSD wear/degradation** from uncontrolled writes — runaway logs, accumulating caches, repeated builds, large project copies, and background processes that never stop.

This skill is **auto-enforced**: an agent that has installed this skill will automatically run checks and reporting without needing manual prompting from the user.

## Structure

```
ssd-wear-guard/
├── SKILL.md              # Main rules + mandatory (agent policy)
├── checklist.md          # Before/during/after checklist
├── scripts/
│   └── guard.mjs         # Tool to detect & limit writes to SSD
└── README.md             # This file
```

## Installation

Copy/move the skill to your agent's skill location, for example:

| Agent | Install Location |
|-------|------------------|
| OpenCode | `~/.opencode/skills/ssd-wear-guard/` |
| Cursor | `.cursor/rules/ssd-wear-guard.mdc` (contents of `SKILL.md`) |
| Cline | `.cline/skills/ssd-wear-guard/` |
| Windsurf | `.windsurf/skills/ssd-wear-guard/` |

For custom agents: inject the contents of `SKILL.md` into the system prompt, and register the path to `scripts/guard.mjs` so it can be called.

Prerequisites:
- Node.js (18.17+, no external dependencies)
- Working directory to protect must be scannable

## Usage (user: plug-and-play)

User does not need to type commands. The agent understands and runs:

```text
Before heavy task:
node "C:/Users/ASUS/.opencode/skills/ssd-wear-guard/scripts/guard.mjs" pre

After task:
node "C:/Users/ASUS/.opencode/skills/ssd-wear-guard/scripts/guard.mjs" post
```

If the agent follows `SKILL.md`, the two commands above are **automatically executed** by the agent on every heavy-write operation.

## `guard.mjs` Commands

| Command | Function |
|---------|----------|
| `pre` | Check disk space + save baseline of working directory size. Block (exit 2) if free space < 15%. |
| `post` | Compare baseline, flag growth ≥ 500 MB, flag log/data files ≥ 100 MB, report write budget. Exit 2 if budget exceeded or free space < 15%. |
| `check` | Quick gate: only check disk space vs thresholds. |
| `scan` | One-off: list largest files + large log/data files in working directory. |
| `record <bytes> <label>` | (Layer 2) Record write event to session log. Use after each significant write (install, build, generate dataset). Exit 2 if task-type budget exceeded. |
| `reset` | (Layer 2) Clear recorded writes for the current task type so the budget counter restarts from zero. |
| `track <id> [label]` | (Layer 3) Register a long-running process (dev server, watcher, test loop) when starting it. |
| `close <id>` | (Layer 3) Mark a tracked process as stopped. `post`/`report` list anything still open (exit 1). |
| `report` | (Layer 4) Full session audit: disk, baseline vs now, growth, write budget with per-event breakdown, open processes, large files, top files. `--out <file>` also exports JSON. Exit 2 if budget exceeded or disk at stop. |
| `plan` | (Layer 5) Dry-run listing of cleanable cache/build/log/temp files with per-item size and total reclaimable. |
| `clean [--yes]` | (Layer 5) Delete cleanable files. Dry-run by default; `--yes` actually deletes. Exit 1 if some deletions fail. |

Exit codes:
- `0` — OK
- `1` — Warning (large growth / large log files / free space below 20%)
- `2` — Block (free space below 15% OR write budget exceeded)

## Write Budget (Layer 2)

This skill tracks cumulative write volume per session against a per-task-type budget:

| Task type | Default budget |
|-----------|----------------|
| build | 500 MB |
| install | 300 MB |
| log | 200 MB |
| data | 1000 MB |
| test | 300 MB |
| default | 500 MB |

- Set task type: flag `--task <name>` (build|install|log|data|test|default).
  If not set, auto-inferred from folder markers (`dist`/`build`/`node_modules` → build).
- Override the budget for a single run with `--budgetMB <n>` (not tied to task type).
- After each significant write, the agent **MUST** call:
  `node guard.mjs record <bytes> <label>`
- `post` automatically shows budget status. If exceeded → exit 2, agent stops and reports.
- **Carry-over**: state persists in tmpdir across sessions. `pre` shows any leftover budget from a previous session with the same task type and recommends `reset` before proceeding.
- **Reset**: `node guard.mjs reset` clears the write counter (use when starting a new session or project).
- State stored in tmpdir as `ssd-guard-budget-<hash>.json` (one file per ROOT + task type).

## Process Sentinel (Layer 3)

Long-running processes (dev servers, watchers, test loops, background builds) keep writing
to disk while nobody remembers they exist. This skill tracks them so nothing leaks:

- When the agent starts a long-running process, it calls
  `node guard.mjs track <id> [label]` (e.g. `track dev-1 "vite dev server"`).
- When the process is stopped, it calls `node guard.mjs close <id>`.
- `post` and `report` list every still-open tracked process; if any remain, exit code is 1,
  reminding the agent to close everything before handoff.
- State stored in tmpdir as `ssd-guard-procs-<hash>.json` (one file per working directory).
- **No auto-kill**: the skill records intent, it does not terminate processes. The agent
  (which knows the PID) or the user does the killing; the sentinel just makes sure it
  actually happens and is visible.

## Cleanup Playbook (Layer 5)

When disk is low or a session ends, the skill can find and reclaim space:

- `node guard.mjs plan` — dry-run list of cleanable items (cache dirs such as
  `node_modules`, `.cache`, `dist`, `build`, `.next`, `__pycache__`, plus log, temp and
  backup files) with per-item size and total reclaimable.
- `node guard.mjs clean` — dry-run by default; shows exactly what would be deleted.
- `node guard.mjs clean --yes` — actually deletes the items.

Always review the plan and confirm with the user before `clean --yes`: deleting build
output or caches may force a slow rebuild. The skill never auto-cleans without the plan
being shown.

## Optional Flags

```
--dir <path>        working directory (default: cwd)
--warnGB <n>        warn threshold GB (default 20)
--stopGB <n>        stop threshold GB (default 15)
--bigFileMB <n>     flag individual log/data files ≥ MB (default 100)
--suspiciousMB <n>  flag session growth ≥ MB (default 500)
--maxFiles <n>      scan cap (default 200000)
--skip "a,b,c"      dirs to skip (default: node_modules,.git,dist,build,.next,__pycache__,.venv,.cache)
--task <name>       task type for budget (default: auto from folder: build|install|log|data|test|default)
--budgetMB <n>      override budget for this run (default: per-task-type budget)
```

Examples:

```bash
node guard.mjs pre --dir "C:\Projects\app" --stopGB 10
node guard.mjs post --suspiciousMB 1000
```

## Risks Handled

| Risk | How it's handled |
|------|------------------|
| Log runaway (infinite loop) | Detect large `.log`/`.out` files + flag session growth |
| Cache/build accumulation | Disk space threshold + baseline comparison + `plan`/`clean` cleanup playbook |
| Heavy ops when SSD nearly full | `check`/`pre` gate blocks at < 15% |
| Unbounded background processes | `track`/`close` process sentinel (Layer 3) + skill rules: timeout, stop watcher/server, cleanup |
| Repeated project copies | Rule: single working directory, avoid large duplication |

## Limitations

- This skill **minimizes risk**, does not guarantee SSD won't wear out. It does not replace physical endurance limits (TBW).
- Detection is based on file sizes & disk space, not direct S.M.A.R.T. reading. For S.M.A.R.T., still use CrystalDiskInfo (Windows) or smartctl (Linux/macOS).
- Skill cannot stop processes outside the agent's control.