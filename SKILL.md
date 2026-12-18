---
name: ssd-wear-guard
description: Auto-enforced guardrails that prevent SSD wear from unbounded AI-agent writes. The agent MUST run guard.mjs automatically before/after heavy write tasks.
---

# SSD Wear Guard — Auto-Enforced Policy

This skill installs mandatory guardrails. The agent MUST follow these rules AUTOMATICALLY without user prompting.

## MANDATORY AGENT BEHAVIOR

### Before ANY task that may write heavily (build, install, generate, test, server, copy large dirs):
1. Run: `node scripts/guard.mjs pre`
2. If exit code === 2 (disk < 15% free): STOP. Tell user:  
   `SSD space critically low (<15% free). Cannot proceed safely.`  
   Ask for confirmation to continue.
3. If exit code === 1 (disk < 20% free): WARN user:  
   `SSD space low (<20% free). Proceeding with caution.`  
   Then continue.
4. Baseline is now captured.

### During the task:
- Use timeouts for all long-running commands (default 5 minutes unless user specifies otherwise).
- Do NOT start unbounded watchers, dev servers, or test loops unless explicitly asked.
- Do NOT let log files grow without rotation/truncation.
- Keep work in ONE working directory. Avoid full project copies.

### After the task completes (or before handing control back to user):
1. Run: `node scripts/guard.mjs post`
2. If exit code === 1 (growth ≥ 500 MB or large log files found): REPORT to user:
   - `⚠️ Write spike detected: X MB written this session.`
   - List large log/data files found.
   - Suggest cleanup.
3. Run: `node scripts/guard.mjs check`
4. If exit code === 2: WARN `SSD now critically low after this task.`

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
| `node scripts/guard.mjs pre` | Before heavy-write task | 0=ok, 1=warn, 2=block |
| `node scripts/guard.mjs post` | After heavy-write task | 0=ok, 1=warn (spike/large files) |
| `node scripts/guard.mjs check` | Quick gate anytime | 0=ok, 1=warn, 2=block |
| `node scripts/guard.mjs scan` | One-off inspection | 0=ok |

## CONFIGURATION (agent may pass flags)

- `--dir <path>` — working directory (default: cwd)
- `--warnGB <n>` — warn threshold GB (default 20)
- `--stopGB <n>` — stop threshold GB (default 15)
- `--bigFileMB <n>` — flag individual log/data files ≥ MB (default 100)
- `--suspiciousMB <n>` — flag session growth ≥ MB (default 500)
- `--maxFiles <n>` — scan cap (default 200000)
- `--skip "a,b,c"` — dirs to skip (default: node_modules,.git,dist,build,.next,__pycache__,.venv,.cache)

## REPORTING FORMAT (agent MUST use after post)

```
## SSD Wear Guard Report
- Session growth: X MB
- Large files flagged: [list]
- Disk free: Y GB (status: ok/warn/stop)
- Active processes to stop: [list]
- Cleanup needed: [list]
```

## Agent compliance note

This skill is not advisory. The agent MUST execute `guard.mjs pre/post/check` automatically around every heavy-write task. Failure to do so violates the skill contract.
