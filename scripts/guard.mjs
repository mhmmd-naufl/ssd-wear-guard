#!/usr/bin/env node
// ssd-wear-guard
// Pre/post write guard for AI agent tasks.
 // No external dependencies. Node 18.17+.
 
import {
  readdirSync, statSync, statfsSync,
  writeFileSync, readFileSync, existsSync,
  rmSync, unlinkSync,
} from "node:fs";
import { join, relative, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
 
// ---------- argv ----------
const argv = process.argv.slice(2);
const cmd = argv[0] || "check";
const flags = parseFlags(argv);
 
// defaults
const DEFAULTS = {
  warnGB: 20,          // warn below
  stopGB: 15,         // stop below
  bigFileMB: 100,     // flag log/data files >= this
  suspiciousMB: 500,  // flag session growth >= this
  maxFiles: 200000,
  skip: "node_modules,.git,dist,build,.next,__pycache__,.venv,.cache",
};
const cfg = { ...DEFAULTS, ...numFlags(flags) };
 
const SKIP = new Set(cfg.skip.split(",").map(s => s.trim()).filter(Boolean));
const LOG_EXT = /\.(log|out|nohup|dump|trace|err)$/i;
const LOG_DIR = /(^|[\\/])logs?([\\/]|$)/i;
 
// ---------- write budget (Layer 2) ----------
// Default per-task-type write budget in MB. If a task type exceeds its budget
// the exit code escalates to 2 (BLOCK), not just 1 (warn).
const BUDGET_DEFAULTS = {
  build: 500,
  install: 300,
  log: 200,
  data: 1000,
  test: 300,
  default: 500,
};
 
function parseFlags(argv) {
  const f = {};
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      if (argv[i + 1] && !argv[i + 1].startsWith("--")) f[key] = argv[++i];
      else f[key] = true;
    }
  }
  return f;
}
 
function numFlags(f) {
  const out = {};
  for (const k of ["warnGB", "stopGB", "bigFileMB", "suspiciousMB", "maxFiles", "budgetMB"])
    if (f[k] !== undefined) out[k] = Number(f[k]);
  if (f.skip !== undefined) out.skip = String(f.skip);
  if (f.dir !== undefined) out.dir = String(f.dir);
  if (f.task !== undefined) out.task = String(f.task);
  return out;
}
const ROOT = resolve(flags.dir ? String(flags.dir) : process.cwd());

// Positional arguments (everything not consumed as a --flag or its value).
const VALUE_FLAGS = new Set([
  "warnGB", "stopGB", "bigFileMB", "suspiciousMB",
  "maxFiles", "skip", "dir", "task", "budgetMB", "out",
]);
function positionals(argv) {
  const out = [];
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      if (VALUE_FLAGS.has(a.slice(2)) && argv[i + 1] !== undefined && !argv[i + 1].startsWith("--")) i++;
    } else out.push(a);
  }
  return out;
}
const args = positionals(argv);
 
// ---------- write budget (Layer 2) ----------
// Active task sticks per working directory until a new `pre` starts a fresh
// session or `reset` clears it, so record/post/report stay on the same budget.
const MAX_WRITE_EVENTS = 200; // per-event detail cap; usedMB stays cumulative

function rootHash() {
  return createHash("sha1").update(ROOT).digest("hex").slice(0, 8);
}
function activeTaskPath() {
  return join(tmpdir(), `ssd-guard-active-${rootHash()}.json`);
}
function readActiveTask() {
  try {
    const t = JSON.parse(readFileSync(activeTaskPath(), "utf8")).task;
    return BUDGET_DEFAULTS[t] !== undefined ? t : null;
  } catch { return null; }
}
function setActiveTask(task) {
  try { writeFileSync(activeTaskPath(), JSON.stringify({ task }, null, 2)); } catch {}
}
function clearActiveTask() {
  try { rmSync(activeTaskPath(), { force: true }); } catch {}
}
function inferTask() {
  for (const marker of ["dist", "build", "node_modules"])
    if (existsSync(join(ROOT, marker))) return "build";
  return "default";
}
function taskType({ fresh = false } = {}) {
  if (flags.task) {
    const t = String(flags.task);
    setActiveTask(t);
    return t;
  }
  if (!fresh) {
    const active = readActiveTask();
    if (active) return active;
  }
  const inferred = inferTask();
  setActiveTask(inferred);
  return inferred;
}

function budgetFor(task) {
  return BUDGET_DEFAULTS[task] ?? BUDGET_DEFAULTS.default;
}
function budgetPath(task) {
  return join(tmpdir(), `ssd-guard-budget-${rootHash()}-${task}.json`);
}
function listBudgetTasks() {
  const prefix = `ssd-guard-budget-${rootHash()}-`;
  const tasks = [];
  let files = [];
  try { files = readdirSync(tmpdir()); } catch { return tasks; }
  for (const f of files) {
    if (!f.startsWith(prefix) || !f.endsWith(".json")) continue;
    const task = f.slice(prefix.length, -".json".length);
    if (BUDGET_DEFAULTS[task] !== undefined) tasks.push(task);
  }
  return tasks;
}
function sumWrites(writes) {
  return (writes || []).reduce((s, w) => s + Number(w.bytes || 0), 0);
}
function loadBudgetState(task) {
  try {
    const st = JSON.parse(readFileSync(budgetPath(task), "utf8"));
    if (!Array.isArray(st.writes)) st.writes = [];
    if (!Number.isFinite(st.totalBytes)) st.totalBytes = sumWrites(st.writes);
    return st;
  } catch {
    return { task, budgetMB: null, totalBytes: 0, writes: [], startedAt: null };
  }
}
function saveBudgetState(st) {
  const task = st.task || taskType();
  st.task = task;
  if (!st.startedAt) st.startedAt = new Date().toISOString();
  writeFileSync(budgetPath(task), JSON.stringify(st, null, 2));
}
function effectiveBudget(task, st) {
  if (cfg.budgetMB !== undefined) return cfg.budgetMB;
  return st?.budgetMB ?? budgetFor(task);
}

// Record a write event. Call after each significant write:
//   `node guard.mjs record <bytes> <label>`
function recordWrite(bytes, label) {
  const task = taskType();
  const st = loadBudgetState(task);
  st.task = task;
  if (!st.budgetMB) st.budgetMB = budgetFor(task);
  st.totalBytes = Number(st.totalBytes) + bytes;
  st.writes.push({ bytes, label, at: new Date().toISOString() });
  if (st.writes.length > MAX_WRITE_EVENTS)
    st.writes.splice(0, st.writes.length - MAX_WRITE_EVENTS);
  saveBudgetState(st);
  const used = st.totalBytes / 1e6;
  const budget = effectiveBudget(task, st);
  if (used > budget)
    console.log(`BUDGET EXCEEDED: ${used.toFixed(1)} MB / ${budget} MB (${task})`);
  return { ...st, budgetUsed: budget };
}

// Check budget without recording. Returns { task, usedMB, budgetMB, over, writes, startedAt }
function checkBudget() {
  const task = taskType();
  const st = loadBudgetState(task);
  const usedMB = (Number(st.totalBytes) || 0) / 1e6;
  const budget = effectiveBudget(task, st);
  return {
    task,
    usedMB: +usedMB.toFixed(2),
    budgetMB: budget,
    over: usedMB > budget,
    writes: st.writes,
    startedAt: st.startedAt || null,
  };
}

// Reset budget state: one task when --task is given, otherwise every task
// recorded for this working directory.
function resetBudget() {
  const explicit = flags.task ? String(flags.task) : null;
  const tasks = explicit ? [explicit] : listBudgetTasks();
  if (tasks.length === 0) {
    console.log(`no budget state found in ${ROOT} (nothing to reset)`);
    clearActiveTask();
    return;
  }
  let reset = 0;
  for (const task of tasks) {
    const p = budgetPath(task);
    if (existsSync(p)) {
      rmSync(p, { force: true });
      reset++;
      console.log(`budget reset for task "${task}" in ${ROOT}`);
    }
  }
  if (reset === 0) console.log(`no budget state found in ${ROOT} (nothing to reset)`);
  if (!explicit || readActiveTask() === explicit) clearActiveTask();
}
 
// ---------- disk ----------
function disk() {
  const st = statfsSync(ROOT);
  const freeGB = (st.bavail * st.bsize) / 1e9;
  const totalGB = (st.blocks * st.bsize) / 1e9;
  const status = freeGB < cfg.stopGB ? "stop" : freeGB < cfg.warnGB ? "warn" : "ok";
  return { freeGB: +freeGB.toFixed(2), totalGB: +totalGB.toFixed(2), status };
}
 
function diskLine() {
  const d = disk();
  const msg = d.status === "stop"
    ? "ABOVE stop threshold - DO NOT run heavy writes here"
    : d.status === "warn"
      ? "LOW free space - warn user, avoid heavy writes"
      : "ok";
  return `disk: free ${d.freeGB} GB / ${d.totalGB} GB  [${d.status}] ${msg}`;
}
 
// ---------- walk ----------
function walk(root) {
  let total = 0, count = 0, truncated = false, depthCut = false;
  const top = [];
  const big = [];
  const cap = Number(cfg.maxFiles);
  function addTop(rel, s) {
    top.push({ p: rel, s });
    top.sort((a, b) => b.s - a.s);
    if (top.length > 15) top.length = 15;
  }
  function rec(dir, depth) {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); }
    catch { return; }
    for (const e of entries) {
      if (e.isSymbolicLink()) continue;
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        if (SKIP.has(e.name)) continue;
        if (depth < 40) rec(p, depth + 1);
        else depthCut = true;
      } else if (e.isFile()) {
        if (count >= cap) { truncated = true; return; }
        let s = 0;
        try { s = statSync(p).size; } catch { continue; }
        total += s; count++;
        addTop(relative(root, p), s);
        const isLog = LOG_EXT.test(e.name) || LOG_DIR.test(p);
        if (isLog && s >= Number(cfg.bigFileMB) * 1e6)
          big.push({ p: relative(root, p), s });
      }
    }
  }
  rec(root, 0);
  return { total, count, truncated, depthCut, top, big };
}
 
// ---------- baseline ----------
function basePath() {
  const h = createHash("sha1").update(ROOT).digest("hex").slice(0, 8);
  return join(tmpdir(), `ssd-guard-${h}.json`);
}
 
// ---------- process sentinel (Layer 3) ----------
function procPath() {
  const h = createHash("sha1").update(ROOT).digest("hex").slice(0, 8);
  return join(tmpdir(), `ssd-guard-procs-${h}.json`);
}
function loadProcState() {
  try {
    return JSON.parse(readFileSync(procPath(), "utf8"));
  } catch {
    return { open: [] };
  }
}
function saveProcState(st) {
  writeFileSync(procPath(), JSON.stringify(st, null, 2));
}
function trackProc(id, label) {
  const st = loadProcState();
  st.open.push({ id, label: label || id, at: new Date().toISOString() });
  saveProcState(st);
  return st;
}
function closeProc(id) {
  const st = loadProcState();
  const before = st.open.length;
  st.open = st.open.filter(p => p.id !== id);
  saveProcState(st);
  return { closed: before - st.open.length, remaining: st.open };
}
function listProcs() {
  const st = loadProcState();
  return st.open;
}
 
// ---------- commands ----------
function fmt(b) {
  const u = ["B", "KB", "MB", "GB", "TB"];
  let i = 0, v = b;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(v < 10 ? 1 : 0)} ${u[i]}`;
}
 
function doCheck() {
  console.log(diskLine());
  const st = disk().status;
  process.exitCode = st === "stop" ? 2 : st === "warn" ? 1 : 0;
}
 
function doPre() {
  const d = disk();
  if (d.status === "stop") {
    console.log(diskLine());
    console.log("BLOCKED: free space below stop threshold. Ask user before writing.");
    process.exitCode = 2;
    return;
  }
  const w = walk(ROOT);
  writeFileSync(basePath(), JSON.stringify({ total: w.total, at: new Date().toISOString() }, null, 2));
  console.log(diskLine());
  console.log(`baseline: ${w.count} files, ${fmt(w.total)} total in ${ROOT}`);
  if (w.truncated) console.log(`note: scan capped at ${cfg.maxFiles} files`);
  if (w.depthCut) console.log("note: directory depth cap (40) reached — deeper folders were skipped");
  for (const f of w.big) console.log(`large log/data: ${fmt(f.s)}  ${f.p}`);
  // New session: ignore a stale active task unless --task was passed explicitly
  taskType({ fresh: true });
  // Show leftover budget from prior session (if any)
  const b = checkBudget();
  if (b.writes.length > 0) {
    console.log(`note: carry-over budget (${b.task}): ${b.usedMB} / ${b.budgetMB} MB recorded previously — run \`reset\` to start fresh`);
    if (b.over) console.log("note: carry-over budget EXCEEDED — recommend reset before proceeding");
  }
  process.exitCode = d.status === "warn" ? 1 : 0;
}
 
function doPost() {
  const d = disk();
  const w = walk(ROOT);
  let base = null;
  try { base = JSON.parse(readFileSync(basePath(), "utf8")); } catch {}
  const growth = base ? w.total - base.total : 0;
  const suspicious = growth >= Number(cfg.suspiciousMB) * 1e6;
  const budget = checkBudget();
  const procs = listProcs();
  console.log(diskLine());
  console.log(`now: ${w.count} files, ${fmt(w.total)} total`);
  if (base) console.log(`growth this session: ${fmt(growth)} (baseline ${fmt(base.total)})`);
  else console.log("note: no baseline captured — run `pre` before the task to measure growth");
  if (suspicious) console.log("WARNING: large write spike - review before continuing.");
  // Budget report (Layer 2)
  if (budget.writes.length > 0) {
    console.log(`write budget (${budget.task}): ${budget.usedMB} MB / ${budget.budgetMB} MB`);
    for (const f of w.big) console.log(`large log/data: ${fmt(f.s)}  ${f.p}`);
    if (budget.over) console.log("BUDGET EXCEEDED: stop and report to user before continuing.");
  } else {
    for (const f of w.big) console.log(`large log/data: ${fmt(f.s)}  ${f.p}`);
  }
  // Process sentinel (Layer 3)
  if (procs.length > 0) {
    console.log(`open processes (${procs.length}) — close each before handoff:`);
    for (const p of procs) console.log(`  ${p.id}  (${p.label})  opened ${p.at}`);
    console.log("close them with: node guard.mjs close <id>");
  }
  if (w.truncated) console.log(`note: scan capped at ${cfg.maxFiles} files`);
  if (w.depthCut) console.log("note: directory depth cap (40) reached — deeper folders were skipped");
  process.exitCode = (!base || suspicious || budget.over || procs.length > 0 || d.status === "warn") ? 1 : 0;
  if (budget.over || d.status === "stop") process.exitCode = 2;
}
 
function doScan() {
  const w = walk(ROOT);
  console.log(`scan ${ROOT}: ${w.count} files, ${fmt(w.total)} total${w.truncated ? " (capped)" : ""}${w.depthCut ? " (depth cap)" : ""}`);
  if (w.depthCut) console.log("note: directory depth cap (40) reached — deeper folders were skipped");
  console.log("\ntop files:");
  for (const f of w.top) console.log(`  ${fmt(f.s).padStart(9)}  ${f.p}`);
  if (w.big.length) {
    console.log("\nlarge logs/data:");
    for (const f of w.big) console.log(`  ${fmt(f.s).padStart(9)}  ${f.p}`);
  }
}
 
function doRecord() {
  // Usage: node guard.mjs record <bytes> <label>
  const bytes = Number(args[0]);
  const label = args[1] || "unlabeled";
  if (args[0] === undefined || !Number.isFinite(bytes) || bytes < 0) {
    console.log("usage: node guard.mjs record <bytes> <label>");
    process.exitCode = 1;
    return;
  }
  const st = recordWrite(bytes, label);
  const used = (Number(st.totalBytes) || 0) / 1e6;
  const budget = st.budgetUsed;
  console.log(`recorded: ${fmt(bytes)} (${label})  session total ${used.toFixed(1)} / ${budget} MB`);
  if (used > budget) {
    console.log("BUDGET EXCEEDED.");
    process.exitCode = 2;
  }
}
 
function doReset() {
  resetBudget();
}
 
function doTrack() {
  // Usage: node guard.mjs track <id> [label]
  const id = args[0] || "proc-" + Date.now();
  const label = args[1] || id;
  const st = trackProc(id, label);
  console.log(`tracked: ${id} (${label}) — ${st.open.length} open process(es)`);
}
 
function doClose() {
  // Usage: node guard.mjs close <id>
  const id = args[0];
  if (!id) {
    console.log("usage: node guard.mjs close <id>");
    process.exitCode = 1;
    return;
  }
  const r = closeProc(id);
  if (r.closed === 0) {
    console.log(`no open process with id "${id}" (already closed or never tracked)`);
    process.exitCode = 1;
  } else {
    console.log(`closed: ${id} — ${r.remaining.length} still open`);
  }
  if (r.remaining.length > 0) {
    console.log("still open:");
    for (const p of r.remaining) console.log(`  ${p.id}  (${p.label})  opened ${p.at}`);
  }
}

// ---------- cleanup playbook (Layer 5) ----------
// Detects cleanable files (cache, build output, old logs) with size estimation.
// Dry-run by default; --yes to actually delete.
const CLEAN_PATTERNS = [
  // Cache directories (entire dirs)
  { type: "dir", name: "node_modules", pattern: /(^|[\\/])node_modules($|[\\/])/i, desc: "npm/yarn/pnpm cache" },
  { type: "dir", name: ".cache", pattern: /(^|[\\/])\.cache($|[\\/])/i, desc: "generic cache" },
  { type: "dir", name: "__pycache__", pattern: /(^|[\\/])__pycache__($|[\\/])/i, desc: "python bytecode cache" },
  { type: "dir", name: ".pytest_cache", pattern: /(^|[\\/])\.pytest_cache($|[\\/])/i, desc: "pytest cache" },
  { type: "dir", name: ".mypy_cache", pattern: /(^|[\\/])\.mypy_cache($|[\\/])/i, desc: "mypy cache" },
  { type: "dir", name: ".ruff_cache", pattern: /(^|[\\/])\.ruff_cache($|[\\/])/i, desc: "ruff cache" },
  { type: "dir", name: "dist", pattern: /(^|[\\/])dist($|[\\/])/i, desc: "build output (dist)" },
  { type: "dir", name: "build", pattern: /(^|[\\/])build($|[\\/])/i, desc: "build output (build)" },
  { type: "dir", name: ".next", pattern: /(^|[\\/])\.next($|[\\/])/i, desc: "Next.js build cache" },
  { type: "dir", name: ".turbo", pattern: /(^|[\\/])\.turbo($|[\\/])/i, desc: "Turborepo cache" },
  { type: "dir", name: ".parcel-cache", pattern: /(^|[\\/])\.parcel-cache($|[\\/])/i, desc: "Parcel cache" },
  { type: "file", name: ".eslintcache", pattern: /(^|[\\/])\.eslintcache$/i, desc: "ESLint cache file" },
  { type: "dir", name: ".coverage", pattern: /(^|[\\/])\.coverage($|[\\/])/i, desc: "coverage reports" },
  { type: "dir", name: ".nyc_output", pattern: /(^|[\\/])\.nyc_output($|[\\/])/i, desc: "nyc coverage output" },
  // Log files (individual files, not dirs)
  { type: "file", name: "*.log", pattern: /\.(log|out|nohup|dump|trace|err)$/i, desc: "log files" },
  // Large temp files
  { type: "file", name: "*.tmp", pattern: /\.(tmp|temp)$/i, desc: "temp files" },
  { type: "file", name: "*.bak", pattern: /\.(bak|backup)$/i, desc: "backup files" },
];

function calcDirSize(dir) {
  let total = 0;
  try {
    const entries = readdirSync(dir, { withFileTypes: true });
    for (const e of entries) {
      if (e.isSymbolicLink()) continue;
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        total += calcDirSize(p);
      } else if (e.isFile()) {
        try { total += statSync(p).size; } catch {}
      }
    }
  } catch {}
  return total;
}

function findCleanable() {
  const results = [];
  function rec(dir) {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); }
    catch { return; }
    for (const e of entries) {
      if (e.isSymbolicLink()) continue;
      const p = join(dir, e.name);
      const rel = relative(ROOT, p);
      if (e.isDirectory()) {
        let matched = false;
        for (const pattern of CLEAN_PATTERNS) {
          if (pattern.type === "dir" && pattern.pattern.test(rel)) {
            const size = calcDirSize(p);
            results.push({ path: rel, type: "dir", name: pattern.name, desc: pattern.desc, bytes: size });
            matched = true;
            break;
          }
        }
        if (!matched && !SKIP.has(e.name)) rec(p);
      } else if (e.isFile()) {
        for (const pattern of CLEAN_PATTERNS) {
          if (pattern.type === "file" && pattern.pattern.test(e.name)) {
            let s = 0;
            try { s = statSync(p).size; } catch {}
            results.push({ path: rel, type: "file", name: pattern.name, desc: pattern.desc, bytes: s });
            break;
          }
        }
      }
    }
  }
  rec(ROOT);
  return results;
}

function doPlan() {
  const items = findCleanable();
  if (items.length === 0) {
    console.log("no cleanable items found");
    return;
  }
  let total = 0;
  console.log("cleanable items (dry-run):");
  for (const it of items) {
    console.log(`  ${fmt(it.bytes).padStart(10)}  ${it.path}  [${it.desc}]`);
    total += it.bytes;
  }
  console.log(`\nTotal reclaimable: ${fmt(total)} (${items.length} item(s))`);
  console.log("\nRun: node guard.mjs clean --yes  to actually delete");
}

function doClean() {
  const dryRun = !flags.yes;
  const items = findCleanable();
  if (items.length === 0) {
    console.log("no cleanable items found");
    return;
  }
  let total = 0, deleted = 0, failed = 0;
  console.log(`${dryRun ? "[DRY-RUN] " : ""}cleaning...`);
  for (const it of items) {
    const full = join(ROOT, it.path);
    try {
      if (dryRun) {
        total += it.bytes;
        console.log(`  ${fmt(it.bytes).padStart(10)}  ${it.path}  [would delete]`);
        deleted++;
      } else if (it.type === "dir") {
        rmSync(full, { recursive: true, force: true });
        total += it.bytes;
        console.log(`  ${fmt(it.bytes).padStart(10)}  ${it.path}  [deleted]`);
        deleted++;
      } else {
        unlinkSync(full);
        total += it.bytes;
        console.log(`  ${fmt(it.bytes).padStart(10)}  ${it.path}  [deleted]`);
        deleted++;
      }
    } catch (e) {
      failed++;
      console.log(`  ${fmt(it.bytes).padStart(10)}  ${it.path}  [ERROR: ${e.message}]`);
    }
  }
  if (dryRun) {
    console.log(`\nDRY-RUN complete. Would reclaim: ${fmt(total)} (${deleted} item(s))`);
    console.log("Run with --yes to execute.");
  } else {
    console.log(`\nClean complete. Reclaimed: ${fmt(total)} (${deleted} item(s), ${failed} failed)`);
    if (failed > 0) process.exitCode = 1;
  }
}

// ---------- session auditor (Layer 4) ----------
// Aggregates all state (disk, baseline, budget, walk) into a single report.
  // Output: console + optional file export via --out <path>.
  function buildAuditReport() {
    const d = disk();
    const w = walk(ROOT);
    let base = null;
    try { base = JSON.parse(readFileSync(basePath(), "utf8")); } catch {}
    const growth = base ? w.total - base.total : 0;
    const budget = checkBudget();
    const procs = listProcs();
    const report = {
      generatedAt: new Date().toISOString(),
      root: ROOT,
      disk: { freeGB: d.freeGB, totalGB: d.totalGB, status: d.status },
      baseline: base ? { totalBytes: base.total, at: base.at } : null,
      now: { totalBytes: w.total, fileCount: w.count, truncated: w.truncated, depthCapped: w.depthCut },
      growthBytes: growth,
      writeBudget: {
        task: budget.task,
        usedMB: budget.usedMB,
        budgetMB: budget.budgetMB,
        over: budget.over,
        startedAt: budget.startedAt,
        writes: budget.writes.map(w2 => ({ bytes: w2.bytes, label: w2.label, at: w2.at })),
      },
      openProcesses: procs.map(p => ({ id: p.id, label: p.label, openedAt: p.at })),
      largeFiles: w.big.map(f => ({ path: f.p, bytes: f.s })),
      topFiles: w.top.map(f => ({ path: f.p, bytes: f.s })),
    };
    return report;
  }
 
  function printAuditReport(report) {
    console.log("## SSD Wear Guard Report");
    console.log(`- Generated: ${report.generatedAt}`);
    console.log(`- Working dir: ${report.root}`);
    console.log(`- Disk free: ${report.disk.freeGB} GB / ${report.disk.totalGB} GB  [${report.disk.status}]`);
    if (report.baseline)
      console.log(`- Baseline: ${fmt(report.baseline.totalBytes)} captured at ${report.baseline.at}`);
    console.log(`- Now: ${fmt(report.now.totalBytes)} total, ${report.now.fileCount} files${report.now.truncated ? " (capped)" : ""}${report.now.depthCapped ? " (depth cap)" : ""}`);
    if (report.now.depthCapped) console.log("  note: directory depth cap (40) reached — deeper folders were skipped");
    console.log(`- Growth this session: ${fmt(report.growthBytes)}`);
    const b = report.writeBudget;
    if (b.writes.length > 0) {
      console.log(`- Write budget (${b.task}): ${b.usedMB} MB / ${b.budgetMB} MB  [${b.over ? "EXCEEDED" : "OK"}]`);
      for (const wr of b.writes)
        console.log(`  - ${fmt(wr.bytes)}  ${wr.label}  (${wr.at})`);
    }
    if (report.openProcesses.length > 0) {
      console.log(`- Open processes (${report.openProcesses.length}) — close before handoff:`);
      for (const p of report.openProcesses)
        console.log(`  - ${p.id}  (${p.label})  opened ${p.openedAt}`);
    }
    if (report.largeFiles.length) {
      console.log(`- Large log/data files:`);
      for (const f of report.largeFiles)
        console.log(`  ${fmt(f.bytes).padStart(9)}  ${f.path}`);
    }
    if (report.topFiles.length) {
      console.log(`- Top files:`);
      for (const f of report.topFiles.slice(0, 10))
        console.log(`  ${fmt(f.bytes).padStart(9)}  ${f.path}`);
    }
  }
 
  function doReport() {
    const report = buildAuditReport();
    printAuditReport(report);
    // Exit 2 if budget exceeded or disk at stop; exit 1 on warn/open processes/export error
    let code = 0;
    if (report.writeBudget.over || report.disk.status === "stop") code = 2;
    else if (report.openProcesses.length > 0 || report.disk.status === "warn") code = 1;
    // Optional file export
    const out = flags.out ? String(flags.out) : null;
    if (out) {
      try {
        writeFileSync(out, JSON.stringify(report, null, 2));
        console.log(`\nreport exported to ${out}`);
      } catch (e) {
        console.error(`ERROR: cannot write report to ${out}: ${e.message}`);
        if (code === 0) code = 1;
      }
    }
    process.exitCode = code;
}

// ---------- CLI validation ----------
function fail(msg) {
  console.error(`ERROR: ${msg}`);
  process.exit(1);
}
function validateCli() {
  const KNOWN = new Set([...VALUE_FLAGS, "yes"]);
  for (const k of Object.keys(flags)) {
    if (!KNOWN.has(k)) fail(`unknown flag --${k}`);
  }
  const NUMERIC = {
    warnGB: { min: 0, exclusive: false, integer: false },
    stopGB: { min: 0, exclusive: false, integer: false },
    bigFileMB: { min: 0, exclusive: false, integer: false },
    suspiciousMB: { min: 0, exclusive: false, integer: false },
    maxFiles: { min: 1, exclusive: false, integer: true },
    budgetMB: { min: 0, exclusive: true, integer: false },
  };
  for (const [k, rule] of Object.entries(NUMERIC)) {
    if (flags[k] === undefined) continue;
    if (flags[k] === true) fail(`--${k} requires a value`);
    const n = Number(flags[k]);
    if (!Number.isFinite(n)) fail(`--${k} must be a number, got "${flags[k]}"`);
    if (rule.integer && !Number.isInteger(n)) fail(`--${k} must be an integer, got "${flags[k]}"`);
    const tooSmall = rule.exclusive ? n <= rule.min : n < rule.min;
    if (tooSmall) fail(`--${k} must be ${rule.exclusive ? ">" : ">="} ${rule.min}, got "${flags[k]}"`);
  }
  for (const k of ["task", "skip", "out"]) {
    if (flags[k] === true) fail(`--${k} requires a value`);
  }
  if (flags.dir === true) fail("--dir requires a path");
  if (flags.task !== undefined && flags.task !== true &&
      BUDGET_DEFAULTS[String(flags.task)] === undefined) {
    fail(`unknown --task "${flags.task}" (expected: ${Object.keys(BUDGET_DEFAULTS).join("|")})`);
  }
  let rootOk = false;
  try { rootOk = existsSync(ROOT) && statSync(ROOT).isDirectory(); } catch {}
  if (!rootOk) fail(`working directory not found or not a directory: ${ROOT}`);
}
validateCli();

switch (cmd) {
  case "pre": doPre(); break;
  case "post": doPost(); break;
  case "record": doRecord(); break;
  case "reset": doReset(); break;
  case "track": doTrack(); break;
  case "close": doClose(); break;
  case "report": doReport(); break;
  case "plan": doPlan(); break;
  case "clean": doClean(); break;
  case "scan": doScan(); break;
  case "check": case "default": doCheck(); break;
  default:
    console.log(`unknown command "${cmd}"\nusage: node guard.mjs <check|pre|post|record|reset|track|close|report|plan|clean|scan> [--dir <path>] [--task build|install|log|data|test] [--budgetMB <n>] [--out <file>] [--warnGB 20] [--stopGB 15]`);
    process.exitCode = 1;
}