import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildRecord } from "../scripts/lib/ledger.mjs";
import { renderPrReview } from "../scripts/lib/pr-review.mjs";
import { amendReview, recordReview, reviewRounds } from "../scripts/lib/review.mjs";
import { approvePlan, runPaths } from "../scripts/lib/run.mjs";
import { approvableProject, decidedPlan } from "./helpers.mjs";

const CLI = fileURLToPath(new URL("../scripts/render-pr-body.mjs", import.meta.url));

async function approved() {
  const repo = await approvableProject();
  const plan = decidedPlan();
  approvePlan(repo.dir, plan);
  const record = (task, round, findings) => recordReview(repo.dir, plan.run, { task, round, findings });
  const amend = (task, amendments) => amendReview(repo.dir, plan.run, { task, amendments });
  const render = () => renderPrReview(repo.dir, plan.run);
  return { ...repo, plan, record, amend, render };
}

const finding = (problem, disposition = "carryover") => ({
  perspective: "正確性",
  severity: disposition === "fix" ? "major" : "minor",
  location: "src/a.js:1",
  problem,
  fix: "f",
  disposition,
  ...(disposition === "rejected" ? { reject_reason: "理由" } : {}),
});

test("記録が欠けていれば例外。修正対象があるタスクは2ラウンド目も要る", async () => {
  const s = await approved();
  s.record("T1", 1, [finding("直す", "fix")]);
  assert.throws(s.render, (e) => /T1: .*2ラウンド目/.test(e.message) && /T2: 1ラウンド目/.test(e.message));
  s.record("T1", 2, []);
  s.record("T2", 1, []);
  assert.match(s.render(), /指摘なし/);
});

test("修正・却下・繰越を分けて載せ、追記した却下と指摘も反映する。元の記録は変えない", async () => {
  const s = await approved();
  s.record("T1", 1, [finding("直した問題", "fix"), finding("残す問題"), finding("異議が通った問題", "fix")]);
  s.record("T1", 2, []);
  s.record("T2", 1, []);
  const file = join(runPaths(s.dir, s.plan.run).dir, "tasks", "T1.review-1.json");
  const original = readFileSync(file, "utf8");

  s.amend("T1", [{ round: 1, index: 3, reject_reason: "コードで確かめた" }]);
  s.amend("T1", [{ round: 2, finding: finding("後から見つけた問題") }]);

  const text = s.render();
  const part = (from, to) => text.slice(text.indexOf(from), text.indexOf(to));
  assert.match(part("修正した指摘", "却下した指摘"), /直した問題/);
  assert.doesNotMatch(part("修正した指摘", "却下した指摘"), /異議が通った問題/);
  assert.match(part("却下した指摘", "繰越"), /異議が通った問題（却下の理由: コードで確かめた）/);
  assert.match(part("繰越", "### T2"), /残す問題[\s\S]*後から見つけた問題/);
  assert.equal(readFileSync(file, "utf8"), original);

  const [t1] = buildRecord(s.dir, s.plan.run).tasks;
  assert.deepEqual(t1.review.by_disposition, { fix: 1, rejected: 1, carryover: 2 });
});

test("修正対象をすべて後から却下したら、2ラウンド目の記録は要らない", async () => {
  const s = await approved();
  s.record("T1", 1, [finding("誤った指摘", "fix")]);
  s.record("T2", 1, []);
  s.amend("T1", [{ round: 1, index: 1, reject_reason: "理由" }]);
  assert.match(s.render(), /誤った指摘/);
});

test("不正な追記は、1件でも混ざっていれば何も書かない", async () => {
  const s = await approved();
  s.record("T1", 1, [finding("p")]);
  const ok = { round: 1, finding: finding("足す") };
  for (const bad of [
    { round: 2, finding: finding("記録のないラウンド") },
    { round: 1, index: 9, reject_reason: "r" },
    { round: 1, index: 1 },
    { round: 1, finding: finding("直す指摘は足せない", "fix") },
    { round: 1, finding: { problem: "形が不正" } },
    null,
  ]) {
    assert.throws(() => s.amend("T1", [ok, bad]), JSON.stringify(bad));
  }
  assert.equal(reviewRounds(s.dir, s.plan.run, "T1")[0].findings.length, 1);
});

test("指摘の文章は1行にし、バッククォートの外の @名前・#番号・< を無効にする", async () => {
  const s = await approved();
  s.record("T1", 1, [finding("Fixes #12 を\n@someone に `List<T> @x #1` で <div>")]);
  s.record("T2", 1, []);
  assert.ok(s.render().includes("Fixes #​12 を @​someone に `List<T> @x #1` で &lt;div>"));
});

test("直近の post が記録した allow 外の変更をタスクごとに載せる。post の結果がなければ何も載せない", async () => {
  const s = await approved();
  s.record("T1", 1, []);
  s.record("T2", 1, []);
  const tasks = join(runPaths(s.dir, s.plan.run).dir, "tasks");
  writeFileSync(join(tasks, "T1.post.json"), JSON.stringify({ ok: true, diff: { outside_allow: ["docs/a.md", "x`y.txt"] } }));

  const text = s.render();
  const t1 = text.slice(text.indexOf("### T1"), text.indexOf("### T2"));
  assert.ok(t1.includes("allow 外の変更:\n\n- `docs/a.md`\n- `` x`y.txt ``"));
  assert.ok(!text.slice(text.indexOf("### T2")).includes("allow 外"));

  writeFileSync(join(tasks, "pr.json"), JSON.stringify({ ok: true, diff: { outside_allow: ["docs/a.md", "late.txt"] } }));
  const withPr = s.render();
  const extra = withPr.slice(withPr.indexOf("### どのタスクの検査にも出ていない allow 外の変更"));
  assert.ok(extra.includes("- `late.txt`"));
  assert.ok(!extra.includes("docs/a.md"));
});

test("render-pr-body CLI は本文の後ろにレビュー欄を足し、記録が欠けていれば何も書かず exit 1", async () => {
  const s = await approved();
  s.put("draft.md", "## 概要\n\n本文\n");
  const { CLAUDE_PROJECT_DIR, ...env } = process.env;
  const run = () =>
    spawnSync(process.execPath, [CLI, "--run", s.plan.run, "--body-file", "draft.md"], { cwd: s.dir, env, encoding: "utf8" });
  const out = join(s.dir, ".tasque", "tmp", "pr-body.md");

  assert.equal(run().status, 1);
  assert.equal(existsSync(out), false);

  s.record("T1", 1, []);
  s.record("T2", 1, []);
  const r = run();
  assert.equal(r.status, 0, r.stderr);
  assert.match(readFileSync(out, "utf8"), /^## 概要\n\n本文\n\n## レビュー\n/);
});
