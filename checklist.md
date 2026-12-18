# SSD Wear Guard Checklist

Use this checklist when an AI agent is about to do file-writing work, builds, tests, installs, or long-running processes.

## Before the task

- [ ] I know the working directory.
- [ ] I know whether the task will create large files.
- [ ] Run `node guard.mjs pre` (or `check` for a quick gate) — free space is above 15%, baseline captured.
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

## After the task

- [ ] Background processes are stopped.
- [ ] Temporary files are removed.
- [ ] Caches/build artifacts are cleaned if safe.
- [ ] Logs are rotated or truncated.
- [ ] Run `node guard.mjs post` — growth is below suspicious threshold, no new huge log files.
- [ ] Run `node guard.mjs check` — free space still above 15%.
- [ ] User is told:
  - [ ] what was created
  - [ ] what was deleted
  - [ ] estimated data written (growth)
  - [ ] what is still active
  - [ ] what may need manual cleanup
