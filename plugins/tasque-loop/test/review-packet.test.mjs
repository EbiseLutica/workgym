import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { writeReviewPacket } from "../scripts/lib/review-packet.mjs";
import { recordReview } from "../scripts/lib/review.mjs";
import { appendAmendment, appendEscalation, approvePlan, recordAnswer } from "../scripts/lib/run.mjs";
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

test("要件と契約を載せ、差分とファイルの中身は写さずにパスと行数だけを載せる", async () => {
  const repo = await implemented();
  const text = packet(repo);

  for (const part of [
    "要件の原文です",
    '"goal": "g"',
    "- `src/a.js` — 差分: `.tasque/tmp/review-T1-1/001.diff`（",
    "- `src/new.md` — 3 行",
    "src/old.js",
    "package-lock.json",
  ]) {
    assert.ok(text.includes(part), part);
  }
  for (const part of ["-const a = 1;", "+const a = 2;", "新しい中身", "削除される中身", "省かれる中身", "allow 外"]) {
    assert.ok(!text.includes(part), part);
  }

  const diff = readFileSync(`${repo.dir}/.tasque/tmp/review-T1-1/001.diff`, "utf8");
  assert.ok(diff.includes("-const a = 1;") && diff.includes("+const a = 2;"));
  const lines = diff.split("\n").length - 1;
  assert.ok(text.includes(`001.diff\`（${lines} 行）`));
  assert.deepEqual(readdirSync(`${repo.dir}/.tasque/tmp/review-T1-1`), ["001.diff"]);
});

test("差分ファイルは連番なので、変更したパス同士がぶつかっても書ける。名前のバッククォートで一覧が崩れない", async () => {
  const repo = makeRepo({ files: { x: "1\n", "x.diff/y": "1\n", "a`b.txt": "1\n" } });
  await verifyBaseline(repo.dir);
  approvePlan(repo.dir, { ...plan(), tasks: [{ ...plan().tasks[0], allow: ["**"], delete: [] }] });
  assert.equal((await verifyPre(repo.dir, "r1", "T1")).ok, true);
  for (const f of ["x", "x.diff/y", "a`b.txt"]) repo.put(f, "2\n");
  assert.equal((await verifyPost(repo.dir, "r1", "T1")).ok, true);

  const text = packet(repo);
  assert.deepEqual(readdirSync(`${repo.dir}/.tasque/tmp/review-T1-1`).sort(), ["001.diff", "002.diff", "003.diff"]);
  assert.ok(text.includes("- `` a`b.txt `` — 差分: "));
});

test("allow の外の変更に印を付け、作り直すと前回の差分ファイルを残さない", async () => {
  const repo = await implemented();
  packet(repo);
  repo.put("src/a.js", "const a = 1;\n");
  repo.put("docs/x.md", "x\n");
  assert.equal((await verifyPost(repo.dir, "r1", "T1")).ok, true);

  const text = packet(repo);
  assert.ok(text.includes("- `docs/x.md` **［allow 外］** — 1 行"));
  assert.ok(text.includes("goal を満たすのに必要だったか"));
  assert.ok(!text.includes("src/a.js"));
  assert.ok(!existsSync(`${repo.dir}/.tasque/tmp/review-T1-1/001.diff`));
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

test("人間が許した例外（追補）があれば、種類とパスを載せる", async () => {
  const repo = await implemented();
  assert.ok(!packet(repo).includes("人間が許した例外"));
  appendEscalation(repo.dir, "r1", { task: "T1", q: "a.js も消したい" });
  recordAnswer(repo.dir, "r1", { task: "T1", answer: "いいよ" });
  appendAmendment(repo.dir, "r1", { task: "T1", kind: "delete", path: "src/a.js", escalation: 1 });
  const text = packet(repo);
  assert.ok(text.includes("## 人間が許した例外（契約の追補）"));
  assert.ok(text.includes("- 削除: `src/a.js`（エスカレーション 1 の回答）"));
});

test("直近の post が通っていない、ラウンド1の記録がないのにラウンド2、なら例外", async () => {
  const repo = await implemented();
  assert.throws(() => packet(repo, 2), /ラウンド 1 の記録がない/);

  writeFileSync(`${repo.dir}/src/old.js`, "作り直した\n");
  assert.equal((await verifyPost(repo.dir, "r1", "T1")).ok, false);
  assert.throws(() => packet(repo), /post が通っていない/);
});
