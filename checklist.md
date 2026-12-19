# SSD Wear Guard Checklist

Use this checklist when an AI agent is about to do file-writing work, builds, tests, installs, or long-running processes.

## Before the task

- [ ] I know the working directory.
- [ ] I know whether the task will create large files.
- [ ] Run `node guard.mjs pre` (or `check` for a quick gate) — free space is above the stop threshold (default 15 GB), baseline captured.
- [ ] If `pre` reports a carry-over budget from a previous session, run `node guard.mjs reset` (or `reset --task <name>`) before writing.
- [ ] If `check` or `pre` exits 2: I stopped, warned the user, and asked before continuing.
- [ ] I confirmed whether cleanup is allowed.
- [ ] I confirmed whether long-running processes are needed.

## During the task

- [ ] No unbounded log growth.
- [ ] No unnecessary watcher/server left running.
- [ ] No repeated full project copies.
- [ ] No repeated dependency installs without need.
- [ ] Long-running commands have timeouts.
- [ ] Unexpected large output is stopped and summarized.
- [ ] After each significant write (install, build output, dataset generation, log flush): call `node guard.mjs record <bytes> <label>`
- [ ] When starting any long-running process (dev server, watcher, test loop): call `node guard.mjs track <id> [label]`

## After the task

- [ ] Close all tracked processes: for each id open, call `node guard.mjs close <id>`
- [ ] Verify no open tracked processes: `node guard.mjs post` must not list any
- [ ] Temporary files are removed.
- [ ] Caches/build artifacts are cleaned if safe.
- [ ] Logs are rotated or truncated.
- [ ] Run `node guard.mjs post` — growth is below suspicious threshold, no new huge log files, no open tracked processes.
- [ ] Run `node guard.mjs check` — free space still above the stop threshold (default 15 GB).
- [ ] For a structured end-of-session report, run `node guard.mjs report` (with `--out <file>` to export JSON).
- [ ] If disk is low or caches/logs accumulated: run `node guard.mjs plan`, show the user, and only run `node guard.mjs clean --yes` after the user confirms.
- [ ] User is told:
  - [ ] what was created
  - [ ] what was deleted
  - [ ] estimated data written (growth)
  - [ ] what is still active
  - [ ] what may need manual cleanup
