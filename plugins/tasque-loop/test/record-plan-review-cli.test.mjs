import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { validatePlan } from "../scripts/lib/contract.mjs";
import { approvePlan, runPaths } from "../scripts/lib/run.mjs";
import { approvableProject, decidedPlan, examplePlan } from "./helpers.mjs";

const CLI = fileURLToPath(new URL("../scripts/record-plan-review.mjs", import.meta.url));

/**
 * 下書きと Red 確認の結果があるプロジェクト。Red 確認の digest は固定の値にする（記録がそれを写すことを確かめるため）。
 * record は報告の文章を .tasque/tmp/plan-review.md に書いて記録する。
 */
async function drafted({ red = true } = {}) {
  const repo = await approvableProject();
  const plan = examplePlan();
  repo.put(".tasque/plan.draft.json", JSON.stringify(plan, null, 2));
  if (red) repo.put(".tasque/plan.draft.red.json", JSON.stringify({ digest: "red-digest", warnings: [] }));
  const { CLAUDE_PROJECT_DIR, ...env } = process.env;
  const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: repo.dir, env, encoding: "utf8" });
  const reportFile = join(repo.dir, ".tasque", "tmp", "plan-review.md");
  const record = (report) => {
    mkdirSync(join(repo.dir, ".tasque", "tmp"), { recursive: true });
    writeFileSync(reportFile, `${report}\n以上\n`);
    return run("--report-file", ".tasque/tmp/plan-review.md");
  };
  const file = join(repo.dir, ".tasque", "plan.draft.plan-review.json");
  const stored = () => JSON.parse(readFileSync(file, "utf8"));
  return { ...repo, plan, run, record, reportFile, file, stored };
}

const isIso = (s) => typeof s === "string" && new Date(s).toISOString() === s;

test("報告の指摘と uncertain の候補を原文のまま、Red 確認を通った下書きのハッシュと一緒に記録し、報告ファイルを消す", async () => {
  const { record, stored, plan, reportFile } = await drafted();
  const r = record(
    [
      "major | テスト | test/config.test.ts:12 | 既定値の補完を確かめていない $(echo x) | 未指定のキーの値を確かめる",
      "nit | 分割 | T2 | 分けすぎ | まとめる",
      "uncertain | T2 | 引数が空文字のときはどうするか",
      "",
    ].join("\n"),
  );
  assert.equal(r.status, 0, r.stderr);

  const entry = stored();
  assert.equal(entry.run, plan.run);
  assert.equal(entry.draft_digest, "red-digest");
  assert.deepEqual(entry.findings, [
    {
      perspective: "テスト",
      severity: "major",
      location: "test/config.test.ts:12",
      problem: "既定値の補完を確かめていない $(echo x)",
      fix: "未指定のキーの値を確かめる",
    },
    { perspective: "分割", severity: "nit", location: "T2", problem: "分けすぎ", fix: "まとめる" },
  ]);
  assert.deepEqual(entry.uncertain, [{ task: "T2", q: "引数が空文字のときはどうするか" }]);
  assert.ok(isIso(entry.recorded_at), entry.recorded_at);
  assert.equal(existsSync(reportFile), false);
});

test("「指摘なし」は空配列で記録できる", async () => {
  const { record, stored } = await drafted();
  const r = record("指摘なし\n");
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual([stored().findings, stored().uncertain], [[], []]);
});

test("同じ run の記録がすでにあれば、上書きせずにエラーにする", async () => {
  const { record, stored } = await drafted();
  assert.equal(record("major | テスト | T1 | p | f").status, 0);
  const before = stored();

  const r = record("指摘なし");
  assert.equal(r.status, 1);
  assert.match(r.stderr, /記録済み/);
  assert.deepEqual(stored(), before);
});

test("別の run の記録が残っていれば上書きする", async () => {
  const { record, stored, put, plan } = await drafted();
  put(".tasque/plan.draft.plan-review.json", JSON.stringify({ run: "2026-01-01-old", findings: [], uncertain: [] }));
  const r = record("major | テスト | T1 | p | f");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(stored().run, plan.run);
});

test("形を満たさない報告と、未読のある報告は、理由を出してエラーにし、何も記録せず報告ファイルを残す", async () => {
  const { record, file, reportFile } = await drafted();
  const cases = [
    ["", /指摘の行も「指摘なし」もない/],
    ["レビューを始めます", /指摘の行も「指摘なし」もない/],
    ["major | 正確性 | T1 | p | f", /観点は/],
    ["major | テスト | T1 | p", /列が足りない/],
    ["uncertain | T9 | q", /task は下書きのタスク ID/],
    ["指摘なし\nmajor | テスト | T1 | p | f", /両方ある/],
    ["指摘なし\n未読: src/a.ts", /読み切れなかった[\s\S]*src\/a\.ts/],
  ];
  for (const [report, pattern] of cases) {
    const r = record(report);
    assert.equal(r.status, 1, report);
    assert.match(r.stderr, pattern, report);
    assert.equal(existsSync(reportFile), true, report);
  }
  assert.equal(existsSync(file), false);
});

test("Red 確認の結果がなければ記録せず、状態の異常として exit 2", async () => {
  const { record, file } = await drafted({ red: false });
  const r = record("指摘なし");
  assert.equal(r.status, 2);
  assert.match(r.stderr, /Red 確認/);
  assert.equal(existsSync(file), false);
});

test("--report-file がなければ使い方を出して exit 2", async () => {
  const { run, file } = await drafted();
  const r = run();
  assert.equal(r.status, 2);
  assert.match(r.stderr, /usage/);
  assert.equal(existsSync(file), false);
});

test("承認すると、同じ run の記録はランのディレクトリに移り、別の run の記録は下書き側に残る", async () => {
  const same = await drafted();
  assert.equal(same.record("major | テスト | T1 | p | f").status, 0);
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
