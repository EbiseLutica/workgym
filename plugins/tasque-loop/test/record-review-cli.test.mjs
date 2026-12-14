import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { recordReview } from "../scripts/lib/review.mjs";
import { approvePlan, runPaths } from "../scripts/lib/run.mjs";
import { approvableProject, decidedPlan } from "./helpers.mjs";

const COLLECT = fileURLToPath(new URL("../scripts/collect-review.mjs", import.meta.url));
const RECORD = fileURLToPath(new URL("../scripts/record-review.mjs", import.meta.url));

/**
 * 承認済みのラン。レビュー結果はまだない。
 * reports は観点ごとの報告の文章を .tasque/tmp/<観点>.md に書き、collect-review に渡す。
 */
async function approved() {
  const repo = await approvableProject();
  const plan = decidedPlan();
  approvePlan(repo.dir, plan);
  const { CLAUDE_PROJECT_DIR, ...env } = process.env;
  const node = (cli, ...args) => spawnSync(process.execPath, [cli, ...args], { cwd: repo.dir, env, encoding: "utf8" });
  const tmp = join(repo.dir, ".tasque", "tmp");
  mkdirSync(tmp, { recursive: true });
  const collect = (task, round, reports) => {
    const args = Object.entries(reports).flatMap(([perspective, text]) => {
      writeFileSync(join(tmp, `${perspective}.md`), `${text}\n以上\n`);
      return ["--report", `${perspective}=.tasque/tmp/${perspective}.md`];
    });
    return node(COLLECT, "--run", plan.run, "--task", task, "--round", String(round), ...args);
  };
  const record = (task, round, decisions) => {
    const args = ["--run", plan.run, "--task", task, "--round", String(round)];
    if (decisions === undefined) return node(RECORD, ...args);
    writeFileSync(join(tmp, "decisions.json"), typeof decisions === "string" ? decisions : JSON.stringify(decisions));
    return node(RECORD, ...args, "--decisions-file", ".tasque/tmp/decisions.json");
  };
  const reviewFile = (task, round) => join(runPaths(repo.dir, plan.run).dir, "tasks", `${task}.review-${round}.json`);
  const collectedFile = (task, round) => join(tmp, `review-${task}-${round}.collected.json`);
  return { dir: repo.dir, plan, tmp, collect, record, reviewFile, collectedFile, node };
}

const none = { 要件: "指摘なし", 正確性: "指摘なし", 整合: "指摘なし" };
const isIso = (s) => typeof s === "string" && new Date(s).toISOString() === s;

test("報告を集めて通し番号を付け、扱いの決定を反映して記録する。既定は blocker・major が fix、minor・nit が carryover", async () => {
  const { plan, tmp, collect, record, reviewFile, collectedFile } = await approved();
  const c = collect("T1", 1, {
    要件: "blocker | src/a.ts:1 | goal を満たさない | 処理を移す",
    正確性: ["major | src/a.ts:10 | 境界値で落ちる | <= にする", "minor | src/a.ts:12 | テスト未カバー: 空配列 | テストを足す"].join("\n"),
    整合: ["major | src/a.ts:10 | 境界の扱いが既存と違う | <= にする", "nit | src/b.ts:3 | 名前 | 揃える"].join("\n"),
  });
  assert.equal(c.status, 0, c.stderr);
  const listed = JSON.parse(c.stdout);
  assert.deepEqual(
    listed.map((f) => [f.no, f.perspective, f.severity]),
    [
      [1, "要件", "blocker"],
      [2, "正確性", "major"],
      [3, "正確性", "minor"],
      [4, "整合", "major"],
      [5, "整合", "nit"],
    ],
  );
  for (const p of ["要件", "正確性", "整合"]) assert.equal(existsSync(join(tmp, `${p}.md`)), false, p);

  const r = record("T1", 1, { reject: [{ no: 1, reason: "要件の2段落目で既存の処理を呼ぶだけでよいとされている" }], duplicate: [{ no: 4, of: 2 }] });
  assert.equal(r.status, 0, r.stderr);
  const saved = JSON.parse(readFileSync(reviewFile("T1", 1), "utf8"));
  assert.equal(saved.run, plan.run);
  assert.equal(saved.round, 1);
  assert.ok(isIso(saved.recorded_at), saved.recorded_at);
  assert.deepEqual(
    saved.findings.map((f) => [f.perspective, f.severity, f.disposition, f.reject_reason]),
    [
      ["要件", "blocker", "rejected", "要件の2段落目で既存の処理を呼ぶだけでよいとされている"],
      ["正確性", "major", "fix", undefined],
      ["正確性", "minor", "carryover", undefined],
      ["整合", "nit", "carryover", undefined],
    ],
  );
  assert.deepEqual(saved.findings[1].duplicates, [
    { perspective: "整合", severity: "major", location: "src/a.ts:10", problem: "境界の扱いが既存と違う", fix: "<= にする" },
  ]);
  assert.equal(existsSync(collectedFile("T1", 1)), false);
  assert.equal(existsSync(join(tmp, "decisions.json")), false);
});

test("重複: 重い指摘を軽い指摘にまとめたり、テスト未カバーをほかの指摘とまとめたりはできない", async () => {
  const { collect, record, reviewFile } = await approved();
  const reports = {
    ...none,
    正確性: ["blocker | a:1 | 落ちる | 直す", "nit | a:1 | 落ちうる | 直す", "minor | a:1 | テスト未カバー: 落ちる | テストを足す"].join("\n"),
  };
  assert.equal(collect("T1", 1, reports).status, 0);
  for (const [decisions, pattern] of [
    [{ duplicate: [{ no: 1, of: 2 }] }, /より軽い nit/],
    [{ duplicate: [{ no: 3, of: 1 }] }, /テスト未カバー/],
  ]) {
    const r = record("T1", 1, decisions);
    assert.equal(r.status, 1, JSON.stringify(decisions));
    assert.match(r.stderr, pattern);
  }
  assert.equal(existsSync(reviewFile("T1", 1)), false);
  assert.equal(record("T1", 1, { duplicate: [{ no: 2, of: 1 }] }).status, 0);
});

test("集め直したら、前の一覧の番号で書いた決定は使えない。集め直しに失敗したら前の一覧は残らない", async () => {
  const { plan, node, collect, record, collectedFile, tmp } = await approved();
  assert.equal(collect("T1", 1, { ...none, 正確性: "major | a:1 | p | f\nmajor | a:2 | q | f" }).status, 0);
  writeFileSync(join(tmp, "decisions.json"), JSON.stringify({ reject: [{ no: 1, reason: "r" }] }));
  const old = Date.now() / 1000 - 60;
  utimesSync(join(tmp, "decisions.json"), old, old);
  assert.equal(collect("T1", 1, { ...none, 正確性: "major | a:2 | q | f\nmajor | a:1 | p | f" }).status, 0);
  const stale = node(RECORD, "--run", plan.run, "--task", "T1", "--round", "1", "--decisions-file", ".tasque/tmp/decisions.json");
  assert.equal(stale.status, 1);
  assert.match(stale.stderr, /一覧より古い/);

  assert.equal(collect("T1", 1, { ...none, 正確性: "途中で" }).status, 1);
  assert.equal(existsSync(collectedFile("T1", 1)), false);
  assert.equal(record("T1", 1).status, 1);
});

test("指摘なしなら決定なしで空配列を記録でき、ラウンド2は別のファイルに書く", async () => {
  const { collect, record, reviewFile } = await approved();
  assert.equal(collect("T1", 1, { ...none, 正確性: "major | a:1 | p | f" }).status, 0);
  assert.equal(record("T1", 1).status, 0);
  assert.equal(collect("T1", 2, none).status, 0);
  const r = record("T1", 2);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(readFileSync(reviewFile("T1", 1), "utf8")).findings.length, 1);
  assert.deepEqual(JSON.parse(readFileSync(reviewFile("T1", 2), "utf8")).findings, []);
});

test("集めるとき: 報告が揃っていない・形を満たさない・未読があれば、やり直す観点を出して exit 1 で何も書かない", async () => {
  const { collect, collectedFile, tmp } = await approved();
  const cases = [
    [{ 要件: "指摘なし", 正確性: "指摘なし" }, /揃っていない: 整合/],
    [{ ...none, 性能: "指摘なし" }, /観点は/],
    [{ ...none, 正確性: "レビュー中…" }, /正確性: 報告の形を満たさない/],
    [{ ...none, 整合: "major | a:1 | p" }, /整合: 報告の形を満たさない.*列が足りない/],
    [{ ...none, 要件: "指摘なし\n未読: src/big.ts" }, /要件: 読み切れなかった.*src\/big\.ts/],
  ];
  for (const [reports, pattern] of cases) {
    const r = collect("T1", 1, reports);
    assert.equal(r.status, 1, JSON.stringify(reports));
    assert.match(r.stderr, pattern, JSON.stringify(reports));
  }
  assert.equal(existsSync(collectedFile("T1", 1)), false);
  assert.equal(existsSync(join(tmp, "正確性.md")), true);
});

test("記録するとき: 決定の番号や形が不正なら exit 1 で何も書かず、一覧を残す", async () => {
  const { collect, record, reviewFile, collectedFile } = await approved();
  assert.equal(collect("T1", 1, { ...none, 正確性: "major | a:1 | p | f\nmajor | a:2 | p | f" }).status, 0);
  const cases = [
    ["{", /JSON として読めない/],
    [[], /オブジェクト/],
    [{ keep: [] }, /キー keep/],
    [{ reject: [{ no: 3, reason: "r" }] }, /no 3 の指摘はない/],
    [{ reject: [{ no: 1 }] }, /reason/],
    [{ reject: [{ no: 1, reason: "r" }], duplicate: [{ no: 1, of: 2 }] }, /2回/],
    [{ duplicate: [{ no: 1, of: 1 }] }, /別の指摘/],
    [{ duplicate: [{ no: 1, of: 2 }, { no: 2, of: 1 }] }, /まとめ先/],
  ];
  for (const [decisions, pattern] of cases) {
    const r = record("T1", 1, decisions);
    assert.equal(r.status, 1, JSON.stringify(decisions));
    assert.match(r.stderr, pattern, JSON.stringify(decisions));
  }
  assert.equal(existsSync(reviewFile("T1", 1)), false);
  assert.equal(existsSync(collectedFile("T1", 1)), true);
});

test("記録するとき: 先に集めていなければ、または同じラウンドが記録済みならエラー", async () => {
  const { collect, record, reviewFile } = await approved();
  const r = record("T1", 1);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /collect-review/);

  assert.equal(collect("T1", 1, none).status, 0);
  assert.equal(record("T1", 1).status, 0);
  const before = readFileSync(reviewFile("T1", 1), "utf8");
  assert.equal(collect("T1", 1, { ...none, 要件: "major | a:1 | p | f" }).status, 0);
  const again = record("T1", 1);
  assert.equal(again.status, 1);
  assert.match(again.stderr, /記録済み/);
  assert.equal(readFileSync(reviewFile("T1", 1), "utf8"), before);
});

test("承認済みのランがない・知らないオプションなど、入力の誤りでないものは exit 2", async () => {
  const { plan, node, collect } = await approved();
  const unknownTask = collect("T9", 1, none);
  assert.equal(unknownTask.status, 2, unknownTask.stderr);
  assert.equal(node(RECORD, "--run", plan.run, "--task", "T1", "--round", "1", "--bogus").status, 2);
});

test("引数が足りない、または --round が 1・2 以外なら使い方を出して exit 2", async () => {
  const { plan, node } = await approved();
  for (const [cli, args] of [
    [COLLECT, ["--run", plan.run, "--task", "T1", "--round", "1"]],
    [COLLECT, ["--run", plan.run, "--task", "T1", "--round", "1", "--report", "要件"]],
    [COLLECT, ["--run", plan.run, "--task", "T1", "--round", "3", "--report", "要件=a.md"]],
    [RECORD, ["--run", plan.run, "--task", "T1"]],
    [RECORD, ["--task", "T1", "--round", "1"]],
    [RECORD, ["--run", plan.run, "--task", "T1", "--round", "x"]],
  ]) {
    const r = node(cli, ...args);
    assert.equal(r.status, 2, `${args.join(" ")}: ${r.stderr}`);
    assert.match(r.stderr, /usage/);
  }
});

test("recordReview は指摘の形を確かめ、不正なら何も書かない", async () => {
  const { dir, plan, reviewFile } = await approved();
  const finding = (extra = {}) => ({
    perspective: "正確性",
    severity: "major",
    location: "a:1",
    problem: "p",
    fix: "f",
    disposition: "fix",
    ...extra,
  });
  const { location, ...noLocation } = finding();
  for (const [name, findings] of Object.entries({
    "配列でない": finding(),
    "perspective が不正": [finding({ perspective: "性能" })],
    "disposition が不正": [finding({ disposition: "later" })],
    "知らないキーがある": [finding({ found_by: ["1体"] })],
    "location がない": [noLocation],
    "rejected なのに reject_reason がない": [finding({ disposition: "rejected" })],
  })) {
    assert.throws(() => recordReview(dir, plan.run, { task: "T1", round: 1, findings }), undefined, name);
  }
  assert.equal(existsSync(reviewFile("T1", 1)), false);
});
