import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { writeReviewPacket } from "../scripts/lib/review-packet.mjs";
import { recordReview } from "../scripts/lib/review.mjs";
import { appendEscalation, approvePlan, recordAnswer } from "../scripts/lib/run.mjs";
import { verifyBaseline, verifyPost, verifyPre } from "../scripts/lib/verify.mjs";
import { makeRepo } from "./helpers.mjs";

const plan = () => ({
  version: 1,
  run: "r1",
  summary: "s",
  request: "要件の原文です",
  base: "main",
  tasks: [
    {
      id: "T1",
      title: "t",
      summary: "s",
      goal: "g",
      allow: ["src/**", "package-lock.json"],
      out_of_scope: [],
      delete: ["src/old.js"],
      tests: [],
      acceptance: [],
      max_diff: { lines: 100, files: 10 },
      uncertain: [],
    },
  ],
});

/**
 * T1 を実装して post を通した状態のラン。
 */
async function implemented() {
  const repo = makeRepo({
    files: {
      "src/a.js": "const a = 1;\n",
      "src/old.js": "削除される中身\n",
      "package-lock.json": "{}\n",
      "tasque.config.json": '{ "diff_exclude": ["package-lock.json"] }\n',
    },
  });
  await verifyBaseline(repo.dir);
  approvePlan(repo.dir, plan());
  assert.equal((await verifyPre(repo.dir, "r1", "T1")).ok, true);
  repo.put("src/a.js", "const a = 2;\n");
  repo.put("src/new.md", "```js\n新しい中身\n```\n");
  repo.put("package-lock.json", '{ "省かれる中身": 1 }\n');
  assert.equal((await verifyPost(repo.dir, "r1", "T1")).ok, true);
  return repo;
}

const packet = (repo, round = 1) => readFileSync(writeReviewPacket(repo.dir, "r1", { task: "T1", round }), "utf8");

test("要件・契約・差分・新規ファイルの中身を載せ、削除と diff_exclude のファイルは名前だけを載せる", async () => {
  const repo = await implemented();
  const text = packet(repo);

  for (const part of ["要件の原文です", '"goal": "g"', "-const a = 1;", "+const a = 2;", "新しい中身", "src/old.js", "package-lock.json"]) {
    assert.ok(text.includes(part), part);
  }
  assert.ok(!text.includes("削除される中身"));
  assert.ok(!text.includes("省かれる中身"));
  // 中身のフェンスより長いフェンスで囲む
  assert.ok(text.includes("````\n```js\n新しい中身\n```\n````"));
});

test("ラウンド2は1ラウンド目の修正対象の指摘だけを載せる。回答済みのエスカレーションも載せる", async () => {
  const repo = await implemented();
  const finding = (problem, disposition) => ({ perspective: "正確性", severity: "major", location: "src/a.js:1", problem, fix: "f", disposition });
  recordReview(repo.dir, "r1", { task: "T1", round: 1, findings: [finding("直す指摘", "fix"), finding("繰り越す指摘", "carryover")] });
  appendEscalation(repo.dir, "r1", { task: "T1", q: "質問です" });
  recordAnswer(repo.dir, "r1", { task: "T1", answer: "回答です" });

  const text = packet(repo, 2);
  assert.ok(text.includes("直す指摘"));
  assert.ok(!text.includes("繰り越す指摘"));
  assert.ok(text.includes("質問です"));
  assert.ok(text.includes("回答です"));
});

test("直近の post が通っていない、ラウンド1の記録がないのにラウンド2、なら例外", async () => {
  const repo = await implemented();
  assert.throws(() => packet(repo, 2), /ラウンド 1 の記録がない/);

  writeFileSync(`${repo.dir}/outside.txt`, "x\n");
  assert.equal((await verifyPost(repo.dir, "r1", "T1")).ok, false);
  assert.throws(() => packet(repo), /post が通っていない/);
});
