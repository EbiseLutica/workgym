import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { appendAmendment, appendEscalation, approvePlan, recordAnswer, runPaths } from "../scripts/lib/run.mjs";
import { makeRepo } from "./helpers.mjs";
import { verifyBaseline } from "../scripts/lib/verify.mjs";

const CLI = fileURLToPath(new URL("../scripts/amend-contract.mjs", import.meta.url));
const RUN = "r1";

const task = (id, extra = {}) => ({
  id,
  title: id,
  summary: "s",
  goal: "g",
  depends_on: [],
  allow: ["src/**"],
  deny: ["src/locked/**"],
  out_of_scope: [],
  tests: [`test/${id}.mjs`],
  acceptance: [{ cmd: `node test/${id}.mjs`, why: "w" }],
  uncertain: [],
  ...extra,
});

/**
 * T1・T2 を承認したラン。T1 に回答済みのエスカレーション（1番）と未回答のもの（2番）、T2 に回答済みのもの（3番）がある。
 */
async function approved() {
  const repo = makeRepo({ files: { "src/old.txt": "old\n", "src/locked/a.txt": "a\n", "CLAUDE.md": "x\n" } });
  await verifyBaseline(repo.dir);
  const tasks = [task("T1", { delete: ["src/gone.txt"] }), task("T2")];
  for (const t of tasks) repo.put(t.tests[0], "process.exit(1);\n");
  repo.put("src/gone.txt", "gone\n");
  repo.git("add", "-A");
  repo.git("commit", "-q", "-m", "tests");
  approvePlan(repo.dir, { version: 1, run: RUN, summary: "s", request: "r", base: "main", tasks });
  appendEscalation(repo.dir, RUN, { task: "T1", q: "q1" });
  recordAnswer(repo.dir, RUN, { task: "T1", answer: "a1" });
  appendEscalation(repo.dir, RUN, { task: "T1", q: "q2" });
  appendEscalation(repo.dir, RUN, { task: "T2", q: "q3" });
  recordAnswer(repo.dir, RUN, { task: "T2", answer: "a3" });
  const amend = (args) => appendAmendment(repo.dir, RUN, { task: "T1", escalation: 1, ...args });
  return { ...repo, amend };
}

test("回答済みのエスカレーションに紐づけて、種類ごとに追補を記録する", async () => {
  const { dir, amend } = await approved();
  amend({ kind: "delete", path: "src/old.txt" });
  amend({ kind: "edit_denied", path: "src/locked/a.txt" });
  amend({ kind: "edit_test", path: "test/T2.mjs" });
  const list = JSON.parse(readFileSync(runPaths(dir, RUN).amendments, "utf8"));
  assert.deepEqual(
    list.map(({ task, kind, path, escalation }) => [task, kind, path, escalation]),
    [
      ["T1", "delete", "src/old.txt", 1],
      ["T1", "edit_denied", "src/locked/a.txt", 1],
      ["T1", "edit_test", "test/T2.mjs", 1],
    ],
  );
});

test("エスカレーションが未回答・別のタスクのもの・存在しないなら記録しない", async () => {
  const { amend } = await approved();
  assert.throws(() => amend({ kind: "delete", path: "src/old.txt", escalation: 2 }), /まだ回答されていない/);
  assert.throws(() => amend({ kind: "delete", path: "src/old.txt", escalation: 3 }), /T2 のもの/);
  assert.throws(() => amend({ kind: "delete", path: "src/old.txt", escalation: 9 }), /はない/);
});

test("保護パス・正規形でないパス・未知の種類は開けない", async () => {
  const { amend } = await approved();
  assert.throws(() => amend({ kind: "delete", path: "CLAUDE.md" }), /追補でも開けない/);
  assert.throws(() => amend({ kind: "edit_denied", path: ".tasque/current" }), /追補でも開けない/);
  assert.throws(() => amend({ kind: "delete", path: "./src/old.txt" }), /\.\/src\/old\.txt:/);
  assert.throws(() => amend({ kind: "rename", path: "src/old.txt" }), /kind は/);
});

test("種類ごとの条件に合わないパスは記録しない", async () => {
  const { amend } = await approved();
  assert.throws(() => amend({ kind: "delete", path: "src/missing.txt" }), /追跡済みのファイルではない/);
  assert.throws(() => amend({ kind: "delete", path: "src/OLD.txt" }), /追跡済みのファイルではない/);
  assert.throws(() => amend({ kind: "delete", path: "test/T1.mjs" }), /受け入れテスト/);
  assert.throws(() => amend({ kind: "delete", path: "src/gone.txt" }), /T1 で消す予定/);
  assert.throws(() => amend({ kind: "edit_denied", path: "src/free.txt" }), /deny に一致しない/);
  assert.throws(() => amend({ kind: "edit_denied", path: "test/T1.mjs" }), /edit_test/);
  assert.throws(() => amend({ kind: "edit_test", path: "test/other.mjs" }), /tests にもない/);
  amend({ kind: "delete", path: "src/old.txt" });
  assert.throws(() => amend({ kind: "delete", path: "src/old.txt" }), /もうある/);
});

test("CLI: 記録した項目を出力し、引数の誤りは exit 2、記録できなければ exit 1", async () => {
  const { dir } = await approved();
  const { CLAUDE_PROJECT_DIR, ...env } = process.env;
  const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: dir, env, encoding: "utf8" });
  const base = ["--run", RUN, "--task", "T1", "--kind", "delete"];

  const ok = run(...base, "--path", "src/old.txt", "--escalation", "1");
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(JSON.parse(ok.stdout).path, "src/old.txt");

  const latest = run("--run", RUN, "--task", "T1", "--kind", "edit_denied", "--path", "src/locked/a.txt");
  assert.equal(latest.status, 0, latest.stderr);
  assert.equal(JSON.parse(latest.stdout).escalation, 1);

  assert.equal(run(...base, "--path", "src/old.txt", "--escalation", "0").status, 2);
  assert.equal(run(...base, "--escalation", "1").status, 2);
  const dup = run(...base, "--path", "src/old.txt", "--escalation", "1");
  assert.equal(dup.status, 1);
  assert.match(dup.stderr, /もうある/);

  const red = run("--run", RUN, "--task", "T1", "--kind", "accept_red");
  assert.equal(red.status, 0, red.stderr);
  assert.equal(JSON.parse(red.stdout).kind, "accept_red");
  const redWithPath = run("--run", RUN, "--task", "T1", "--kind", "accept_red", "--path", "src/old.txt");
  assert.equal(redWithPath.status, 1);
  assert.match(redWithPath.stderr, /パスを渡さない/);
});
