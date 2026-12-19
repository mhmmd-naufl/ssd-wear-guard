// Automated QA tests for ssd-wear-guard. Zero dependencies; uses node:test.
// Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdtempSync, mkdirSync, writeFileSync, readFileSync,
  existsSync, rmSync, readdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

const HERE = dirname(fileURLToPath(import.meta.url));
const GUARD = resolve(HERE, "..", "scripts", "guard.mjs");

function rootHash(dir) {
  return createHash("sha1").update(resolve(dir)).digest("hex").slice(0, 8);
}
function cleanupState(dir) {
  const h = rootHash(dir);
  let files = [];
  try { files = readdirSync(tmpdir()); } catch { return; }
  for (const f of files) {
    if (f.startsWith("ssd-guard-") && f.includes(h))
      try { rmSync(join(tmpdir(), f), { force: true }); } catch {}
  }
}
function makeProject(t, name = "proj") {
  const base = mkdtempSync(join(tmpdir(), "ssd-guard-test-"));
  const dir = join(base, name);
  mkdirSync(dir, { recursive: true });
  t.after(() => {
    cleanupState(dir);
    rmSync(base, { recursive: true, force: true });
  });
  return { base, dir };
}
function run(dir, ...args) {
  const r = spawnSync(process.execPath, [GUARD, ...args, "--dir", dir], {
    encoding: "utf8",
    timeout: 60000,
  });
  return { code: r.status, out: r.stdout || "", err: r.stderr || "" };
}
const OK = ["--warnGB", "0", "--stopGB", "0"];

test("check/pre/post exit codes follow disk thresholds", (t) => {
  const { dir } = makeProject(t);
  writeFileSync(join(dir, "a.txt"), "hello");

  const ok = run(dir, "check", ...OK);
  assert.equal(ok.code, 0);
  assert.match(ok.out, /\[ok\]/);

  const warn = run(dir, "check", "--warnGB", "999999", "--stopGB", "0");
  assert.equal(warn.code, 1);
  assert.match(warn.out, /\[warn\]/);

  const stop = run(dir, "check", "--stopGB", "999999", "--warnGB", "0");
  assert.equal(stop.code, 2);
  assert.match(stop.out, /\[stop\]/);

  const preWarn = run(dir, "pre", "--warnGB", "999999", "--stopGB", "0");
  assert.equal(preWarn.code, 1);
  assert.match(preWarn.out, /baseline:/);

  const preStop = run(dir, "pre", "--stopGB", "999999", "--warnGB", "0");
  assert.equal(preStop.code, 2);
  assert.match(preStop.out, /BLOCKED/);
});

test("invalid CLI input fails cleanly with exit 1 (no stack traces)", (t) => {
  const { dir } = makeProject(t);
  const missing = run(join(dir, "does-not-exist"), "check");
  assert.equal(missing.code, 1);
  assert.match(missing.err, /^ERROR: working directory not found/);
  assert.doesNotMatch(missing.err, /at .*guard\.mjs/);

  const cases = [
    ["check", "--stopGB", "abc"],
    ["check", "--warnGB", "-1"],
    ["pre", "--maxFiles", "abc"],
    ["pre", "--maxFiles", "0"],
    ["check", "--budgetMB", "0"],
    ["check", "--unknownFlag", "1"],
    ["check", "--task", "bogus"],
  ];
  for (const args of cases) {
    const r = run(dir, ...args);
    assert.equal(r.code, 1, `args: ${args.join(" ")}`);
    assert.match(r.err, /^ERROR: /, `args: ${args.join(" ")}`);
    assert.doesNotMatch(r.err, /guard\.mjs:\d+/, `args: ${args.join(" ")}`);
  }
});

test("pre/post baseline growth, large log detection, and missing baseline warning", (t) => {
  const { dir } = makeProject(t);
  mkdirSync(join(dir, "logs"));
  writeFileSync(join(dir, "logs", "app.log"), "x".repeat(2_000_000));

  const pre = run(dir, "pre", "--bigFileMB", "1", ...OK);
  assert.equal(pre.code, 0);
  assert.match(pre.out, /baseline:/);
  assert.match(pre.out, /large log\/data:.*logs[\\/]app\.log/);

  writeFileSync(join(dir, "new.bin"), Buffer.alloc(5000));
  const post = run(dir, "post", "--bigFileMB", "1", ...OK);
  assert.equal(post.code, 0);
  assert.match(post.out, /growth this session:/);
  assert.match(post.out, /large log\/data:.*logs[\\/]app\.log/);

  const { dir: dir2 } = makeProject(t, "nopre");
  writeFileSync(join(dir2, "a.bin"), Buffer.alloc(1000));
  const noPre = run(dir2, "post", ...OK);
  assert.equal(noPre.code, 1);
  assert.match(noPre.out, /no baseline captured/);
});

test("record: cumulative usedMB survives the 200-event detail cap", { timeout: 120000 }, (t) => {
  const { dir } = makeProject(t);
  let r200, r201;
  for (let i = 1; i <= 201; i++) {
    const r = run(dir, "record", "--task", "data", "--budgetMB", "200", "1000000", `w${i}`);
    if (i === 200) r200 = r;
    if (i === 201) r201 = r;
  }
  assert.equal(r200.code, 0);
  assert.match(r200.out, /session total 200\.0 \/ 200 MB/);
  assert.equal(r201.code, 2);
  assert.match(r201.out, /BUDGET EXCEEDED/);
  assert.match(r201.out, /session total 201\.0 \/ 200 MB/);

  const jsonPath = join(dir, "audit.json");
  const report = run(dir, "report", "--task", "data", "--budgetMB", "200", "--out", jsonPath);
  assert.equal(report.code, 2);
  const audit = JSON.parse(readFileSync(jsonPath, "utf8"));
  assert.equal(audit.writeBudget.usedMB, 201);
  assert.equal(audit.writeBudget.over, true);
  assert.equal(audit.writeBudget.writes.length, 200);
  assert.equal(audit.writeBudget.writes[0].label, "w2");
  assert.equal(audit.writeBudget.writes.at(-1).label, "w201");
});

test("--budgetMB override applies to one invocation only", (t) => {
  const { dir } = makeProject(t);
  const first = run(dir, "record", "--budgetMB", "1", "100", "first");
  assert.equal(first.code, 0);
  assert.match(first.out, /\/ 1 MB/);

  const second = run(dir, "record", "2000000", "second");
  assert.equal(second.code, 0);
  assert.match(second.out, /\/ 500 MB/);
});

test("active task sticks for record/post/report; reset clears all tasks", (t) => {
  const { dir } = makeProject(t);
  assert.equal(run(dir, "pre", "--task", "install", ...OK).code, 0);
  const rec = run(dir, "record", "--task", "install", "--budgetMB", "1", "2000000", "big");
  assert.equal(rec.code, 2);

  const post = run(dir, "post", ...OK);
  assert.equal(post.code, 0);
  assert.match(post.out, /write budget \(install\): 2 MB \/ 300 MB/);

  const report = run(dir, "report", ...OK);
  assert.equal(report.code, 0);
  assert.match(report.out, /Write budget \(install\): 2 MB \/ 300 MB/);

  const reset = run(dir, "reset");
  assert.equal(reset.code, 0);
  assert.match(reset.out, /budget reset for task "install"/);

  const postAfter = run(dir, "post", ...OK);
  assert.equal(postAfter.code, 0);
  assert.doesNotMatch(postAfter.out, /write budget/);
});

test("pre without --task starts a fresh session task (ignores stale active task)", (t) => {
  const { dir } = makeProject(t);
  assert.equal(run(dir, "record", "--task", "data", "1000", "old").code, 0);
  const pre = run(dir, "pre", ...OK);
  assert.equal(pre.code, 0);
  assert.doesNotMatch(pre.out, /carry-over budget/);
  const post = run(dir, "post", ...OK);
  assert.equal(post.code, 0);
  assert.doesNotMatch(post.out, /write budget/);
});

test("track/close sentinel and report JSON schema + export errors", (t) => {
  const { dir } = makeProject(t);
  assert.equal(run(dir, "pre", ...OK).code, 0);
  assert.equal(run(dir, "track", "dev-1", "vite dev server").code, 0);

  const jsonPath = join(dir, "audit.json");
  const open = run(dir, "report", "--out", jsonPath, ...OK);
  assert.equal(open.code, 1);
  const audit = JSON.parse(readFileSync(jsonPath, "utf8"));
  for (const key of [
    "generatedAt", "root", "disk", "baseline", "now", "growthBytes",
    "writeBudget", "openProcesses", "largeFiles", "topFiles",
  ]) assert.ok(key in audit, `missing report key: ${key}`);
  assert.equal(audit.now.depthCapped, false);
  assert.equal(audit.openProcesses.length, 1);
  assert.equal(audit.openProcesses[0].id, "dev-1");

  assert.equal(run(dir, "close", "dev-1").code, 0);
  const unknown = run(dir, "close", "never-tracked");
  assert.equal(unknown.code, 1);
  assert.equal(run(dir, "report", ...OK).code, 0);

  const badOut = run(dir, "report", "--out", join(dir, "no", "such", "dir", "x.json"), ...OK);
  assert.equal(badOut.code, 1);
  assert.match(badOut.err, /^ERROR: cannot write report/);

  const warn = run(dir, "report", "--warnGB", "999999", "--stopGB", "0");
  assert.equal(warn.code, 1);
  const stop = run(dir, "report", "--stopGB", "999999", "--warnGB", "0");
  assert.equal(stop.code, 2);
});

test("plan is dry-run; clean deletes only cleanable items and requires --yes to execute", (t) => {
  const { dir } = makeProject(t);
  mkdirSync(join(dir, "node_modules", "pkg"), { recursive: true });
  mkdirSync(join(dir, "dist"), { recursive: true });
  mkdirSync(join(dir, "src"), { recursive: true });
  mkdirSync(join(dir, ".git"), { recursive: true });
  mkdirSync(join(dir, "logs"), { recursive: true });
  writeFileSync(join(dir, "node_modules", "pkg", "i.js"), "a".repeat(1_000_000));
  writeFileSync(join(dir, "dist", "b.js"), "b".repeat(1_000_000));
  writeFileSync(join(dir, "src", "keep.js"), "keep");
  writeFileSync(join(dir, ".git", "config"), "keep");
  writeFileSync(join(dir, "logs", "old.log"), "c".repeat(1_000_000));

  const plan = run(dir, "plan");
  assert.equal(plan.code, 0);
  assert.match(plan.out, /node_modules/);
  assert.match(plan.out, /dist/);
  assert.match(plan.out, /Total reclaimable:/);

  const dry = run(dir, "clean");
  assert.equal(dry.code, 0);
  assert.match(dry.out, /\[DRY-RUN\]/);
  assert.ok(existsSync(join(dir, "dist")));

  const exec = run(dir, "clean", "--yes");
  assert.equal(exec.code, 0);
  assert.match(exec.out, /Clean complete/);
  assert.ok(!existsSync(join(dir, "node_modules")));
  assert.ok(!existsSync(join(dir, "dist")));
  assert.ok(!existsSync(join(dir, "logs", "old.log")));
  assert.ok(existsSync(join(dir, "src", "keep.js")));
  assert.ok(existsSync(join(dir, ".git", "config")));
});

test("unicode/space paths and corrupted state files do not crash", (t) => {
  const { dir } = makeProject(t, "sg test ü ñ");
  writeFileSync(join(dir, "a file.txt"), "x".repeat(100));
  assert.equal(run(dir, "pre", ...OK).code, 0);
  const post = run(dir, "post", ...OK);
  assert.equal(post.code, 0);
  assert.match(post.out, /growth this session:/);

  const h = rootHash(dir);
  for (const name of [
    `ssd-guard-${h}.json`,
    `ssd-guard-procs-${h}.json`,
    `ssd-guard-active-${h}.json`,
    `ssd-guard-budget-${h}-default.json`,
  ]) writeFileSync(join(tmpdir(), name), "{not valid json");

  const scan = run(dir, "scan");
  assert.equal(scan.code, 0);
  assert.equal(scan.err, "");
  const report = run(dir, "report", ...OK);
  assert.equal(report.code, 0);
  assert.equal(report.err, "");
  const postNoBaseline = run(dir, "post", ...OK);
  assert.equal(postNoBaseline.code, 1);
  assert.match(postNoBaseline.out, /no baseline captured/);
});

test("depth cap is detected and reported", (t) => {
  const { dir } = makeProject(t);
  let cur = dir;
  for (let i = 0; i < 45; i++) cur = join(cur, `d${i}`);
  mkdirSync(cur, { recursive: true });
  writeFileSync(join(cur, "deep.bin"), "x".repeat(5000));

  const scan = run(dir, "scan");
  assert.equal(scan.code, 0);
  assert.match(scan.out, /\(depth cap\)/);
  assert.match(scan.out, /0 files/);

  const pre = run(dir, "pre", ...OK);
  assert.equal(pre.code, 0);
  assert.match(pre.out, /depth cap \(40\) reached/);
});
