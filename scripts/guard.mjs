#!/usr/bin/env node
// ssd-wear-guard
// Pre/post write guard for AI agent tasks.
// No external dependencies. Node 18.17+.

import {
  readdirSync, statSync, statfsSync,
  writeFileSync, readFileSync, existsSync, mkdirSync,
} from "node:fs";
import { join, relative } from "node:path";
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
  for (const k of ["warnGB", "stopGB", "bigFileMB", "suspiciousMB", "maxFiles"])
    if (f[k] !== undefined) out[k] = Number(f[k]);
  if (f.skip !== undefined) out.skip = String(f.skip);
  if (f.dir !== undefined) out.dir = String(f.dir);
  if (f.task !== undefined) out.task = String(f.task);
  return out;
}
const ROOT = flags.dir ? String(flags.dir) : process.cwd();

// ---------- write budget (Layer 2) ----------
// Task type: via --task flag, or inferred from markers in ROOT.
function taskType() {
  if (flags.task) return String(flags.task);
  for (const marker of ["dist", "build", "node_modules"])
    if (existsSync(join(ROOT, marker))) return "build";
  return "default";
}
function budgetMBFor(task) {
  return BUDGET_DEFAULTS[task] ?? BUDGET_DEFAULTS.default;
}
function budgetPath() {
  const h = createHash("sha1").update(ROOT + "::" + taskType()).digest("hex").slice(0, 8);
  return join(tmpdir(), `ssd-guard-budget-${h}.json`);
}
function loadBudgetState() {
  try {
    return JSON.parse(readFileSync(budgetPath(), "utf8"));
  } catch {
    return { taskType: taskType(), writes: [] };
  }
}
function saveBudgetState(st) {
  writeFileSync(budgetPath(), JSON.stringify(st, null, 2));
}
// Record a write event. Call after each significant write:
//   `node guard.mjs record <bytes> <label>`
function recordWrite(bytes, label) {
  const st = loadBudgetState();
  st.writes.push({ bytes, label, at: new Date().toISOString() });
  if (st.writes.length > 200) st.writes.splice(0, st.writes.length - 200);
  saveBudgetState(st);
  const used = st.writes.reduce((s, w) => s + w.bytes, 0) / 1e6;
  const budget = budgetMBFor(st.taskType || taskType());
  if (used > budget)
    console.log(`BUDGET EXCEEDED: ${used.toFixed(1)} MB / ${budget} MB (${st.taskType})`);
  return st;
}
// Check budget without recording. Returns { taskType, usedMB, budgetMB, over, writes }
function checkBudget() {
  const st = loadBudgetState();
  const task = st.taskType || taskType();
  const budget = budgetMBFor(task);
  const usedMB = st.writes.reduce((s, w) => s + w.bytes, 0) / 1e6;
  return {
    taskType: task,
    usedMB: +usedMB.toFixed(2),
    budgetMB: budget,
    over: usedMB > budget,
    writes: st.writes,
  };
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
  let total = 0, count = 0, truncated = false;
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
  return { total, count, truncated, top, big };
}

// ---------- baseline ----------
function basePath() {
  const h = createHash("sha1").update(ROOT).digest("hex").slice(0, 8);
  return join(tmpdir(), `ssd-guard-${h}.json`);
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
  process.exitCode = disk().status === "stop" ? 2 : 0;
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
  for (const f of w.big) console.log(`large log/data: ${fmt(f.s)}  ${f.p}`);
}

function doPost() {
  const d = disk();
  const w = walk(ROOT);
  let base = null;
  try { base = JSON.parse(readFileSync(basePath(), "utf8")); } catch {}
  const growth = base ? w.total - base.total : 0;
  const suspicious = growth >= Number(cfg.suspiciousMB) * 1e6;
  const budget = checkBudget();
  console.log(diskLine());
  console.log(`now: ${w.count} files, ${fmt(w.total)} total`);
  if (base) console.log(`growth this session: ${fmt(growth)} (baseline ${fmt(base.total)})`);
  if (suspicious) console.log("WARNING: large write spike - review before continuing.");
  // Budget report (Layer 2)
  if (budget.writes.length > 0) {
    console.log(`write budget (${budget.taskType}): ${budget.usedMB} MB / ${budget.budgetMB} MB`);
    for (const f of w.big) console.log(`large log/data: ${fmt(f.s)}  ${f.p}`);
    if (budget.over) console.log("BUDGET EXCEEDED: stop and report to user before continuing.");
  } else {
    for (const f of w.big) console.log(`large log/data: ${fmt(f.s)}  ${f.p}`);
  }
  if (w.truncated) console.log(`note: scan capped at ${cfg.maxFiles} files`);
  process.exitCode = (suspicious || budget.over || d.status === "stop") ? 1 : 0;
  if (budget.over || d.status === "stop") process.exitCode = 2;
}

function doScan() {
  const w = walk(ROOT);
  console.log(`scan ${ROOT}: ${w.count} files, ${fmt(w.total)} total${w.truncated ? " (capped)" : ""}`);
  console.log("\ntop files:");
  for (const f of w.top) console.log(`  ${fmt(f.s).padStart(9)}  ${f.p}`);
  if (w.big.length) {
    console.log("\nlarge logs/data:");
    for (const f of w.big) console.log(`  ${fmt(f.s).padStart(9)}  ${f.p}`);
  }
}

function doRecord() {
  // Usage: node guard.mjs record <bytes> <label>
  const bytes = Number(argv[1] || 0);
  const label = argv[2] || "unlabeled";
  const st = recordWrite(bytes, label);
  const used = st.writes.reduce((s, w) => s + w.bytes, 0) / 1e6;
  const budget = budgetMBFor(st.taskType || taskType());
  console.log(`recorded: ${fmt(bytes)} (${label})  session total ${used.toFixed(1)} / ${budget} MB`);
  if (used > budget) {
    console.log("BUDGET EXCEEDED.");
    process.exitCode = 2;
  }
}

switch (cmd) {
  case "pre": doPre(); break;
  case "post": doPost(); break;
  case "record": doRecord(); break;
  case "scan": doScan(); break;
  case "check": case "default": doCheck(); break;
  default:
    console.log(`unknown command "${cmd}"\nusage: node guard.mjs <check|pre|post|record|scan> [--dir <path>] [--task build|install|log|data|test] [--warnGB 20] [--stopGB 15]`);
    process.exitCode = 1;
}
