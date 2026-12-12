import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { validatePlan } from "../scripts/lib/contract.mjs";
import { approvePlan, runPaths } from "../scripts/lib/run.mjs";
import { approvableProject, decidedPlan, examplePlan } from "./helpers.mjs";

const CLI = fileURLToPath(new URL("../scripts/record-plan-review.mjs", import.meta.url));

/**
 * 下書きと Red 確認の結果があるプロジェクト。Red 確認の digest は固定の値にする（記録がそれを写すことを確かめるため）。
 */
async function drafted({ red = true } = {}) {
  const repo = await approvableProject();
  const plan = examplePlan();
  repo.put(".tasque/plan.draft.json", JSON.stringify(plan, null, 2));
  if (red) repo.put(".tasque/plan.draft.red.json", JSON.stringify({ digest: "red-digest", warnings: [] }));
  const { CLAUDE_PROJECT_DIR, ...env } = process.env;
  const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: repo.dir, env, encoding: "utf8" });
  const record = (result) => {
    writeFileSync(join(repo.dir, "result.json"), typeof result === "string" ? result : JSON.stringify(result));
    return run("--result-file", "result.json");
  };
  const file = join(repo.dir, ".tasque", "plan.draft.plan-review.json");
  const stored = () => JSON.parse(readFileSync(file, "utf8"));
  return { ...repo, plan, run, record, file, stored };
}

const finding = (over = {}) => ({
  perspective: "テスト",
  severity: "major",
  location: "test/config.test.ts:12",
  problem: "既定値の補完を確かめていない $(echo x)",
  fix: "未指定のキーの値を確かめる",
  ...over,
});

const isIso = (s) => typeof s === "string" && new Date(s).toISOString() === s;

test("指摘と uncertain の候補を原文のまま、Red 確認を通った下書きのハッシュと一緒に記録する", async () => {
  const { record, stored, plan } = await drafted();
  const result = {
    findings: [
      finding(),
      finding({ perspective: "分割", severity: "nit", location: "T2" }),
      finding({ perspective: "過剰", location: "T1", problem: "使い手のないオプション", fix: "out_of_scope に回す" }),
    ],
    uncertain: [{ task: "T2", q: "引数が空文字のときはどうするか" }],
  };
  const r = record(result);
  assert.equal(r.status, 0, r.stderr);

  const entry = stored();
  assert.equal(entry.run, plan.run);
  assert.equal(entry.draft_digest, "red-digest");
  assert.deepEqual(entry.findings, result.findings);
  assert.deepEqual(entry.uncertain, result.uncertain);
  assert.ok(isIso(entry.recorded_at), entry.recorded_at);
});

test("指摘なしは空配列で記録できる", async () => {
  const { record, stored } = await drafted();
  const r = record({ findings: [], uncertain: [] });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual([stored().findings, stored().uncertain], [[], []]);
});

test("同じ run の記録がすでにあれば、上書きせずにエラーにする", async () => {
  const { record, stored } = await drafted();
  assert.equal(record({ findings: [finding()], uncertain: [] }).status, 0);
  const before = stored();

  const r = record({ findings: [], uncertain: [] });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /記録済み/);
  assert.deepEqual(stored(), before);
});

test("別の run の記録が残っていれば上書きする", async () => {
  const { record, stored, put, plan } = await drafted();
  put(".tasque/plan.draft.plan-review.json", JSON.stringify({ run: "2026-01-01-old", findings: [], uncertain: [] }));
  const r = record({ findings: [finding()], uncertain: [] });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(stored().run, plan.run);
});

test("形が不正な結果は、理由を出してエラーにし、何も記録しない", async () => {
  const { record, file } = await drafted();
  const cases = [
    ["[]", /findings, uncertain/],
    [{ findings: [] }, /uncertain は配列/],
    [{ findings: [], uncertain: [], extra: 1 }, /キー extra/],
    [{ findings: [finding({ perspective: "正確性" })], uncertain: [] }, /perspective/],
    [{ findings: [finding({ severity: "critical" })], uncertain: [] }, /severity/],
    [{ findings: [finding({ problem: " " })], uncertain: [] }, /problem/],
    [{ findings: [finding({ disposition: "fix" })], uncertain: [] }, /キー disposition/],
    [{ findings: [], uncertain: [{ task: "T9", q: "q" }] }, /task は下書きのタスク ID/],
    [{ findings: [], uncertain: [{ task: "T1", q: "" }] }, /q は空でない/],
    ["{", /JSON として読めない/],
  ];
  for (const [result, pattern] of cases) {
    const r = record(result);
    assert.equal(r.status, 1, JSON.stringify(result));
    assert.match(r.stderr, pattern, JSON.stringify(result));
  }
  assert.equal(existsSync(file), false);
});

test("Red 確認の結果がなければ記録しない", async () => {
  const { record, file } = await drafted({ red: false });
  const r = record({ findings: [], uncertain: [] });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Red 確認/);
  assert.equal(existsSync(file), false);
});

test("--result-file がなければ使い方を出して exit 2", async () => {
  const { run, file } = await drafted();
  const r = run();
  assert.equal(r.status, 2);
  assert.match(r.stderr, /usage/);
  assert.equal(existsSync(file), false);
});

test("承認すると、同じ run の記録はランのディレクトリに移り、別の run の記録は下書き側に残る", async () => {
  const same = await drafted();
  assert.equal(same.record({ findings: [finding()], uncertain: [] }).status, 0);
  const recorded = same.stored();
  const plan = decidedPlan();
  approvePlan(same.dir, plan);
  assert.equal(existsSync(same.file), false);
  assert.deepEqual(JSON.parse(readFileSync(runPaths(same.dir, plan.run).planReview, "utf8")), recorded);

  const other = await drafted();
  other.put(".tasque/plan.draft.plan-review.json", JSON.stringify({ run: "2026-01-01-old", findings: [], uncertain: [] }));
  approvePlan(other.dir, decidedPlan());
  assert.equal(existsSync(other.file), true);
  assert.equal(existsSync(runPaths(other.dir, plan.run).planReview), false);
});

test("契約の uncertain は raised_by に plan-reviewer を使える", () => {
  const plan = examplePlan();
  plan.tasks[0].uncertain.push({ q: "候補", raised_by: "plan-reviewer", decision: null });
  assert.deepEqual(validatePlan(plan), []);
});
