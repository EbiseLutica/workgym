import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { commitRun } from "../scripts/lib/commit.mjs";
import { approvePlan } from "../scripts/lib/run.mjs";
import { verifyBaseline, verifyPost, verifyPre } from "../scripts/lib/verify.mjs";
import { makeRepo } from "./helpers.mjs";

const CLI = fileURLToPath(new URL("../scripts/commit.mjs", import.meta.url));
const RUN = "r1";

const task = (id, extra = {}) => ({
  id,
  title: `${id} を作る`,
  summary: "s",
  goal: "src/impl.txt に ok と書く",
  depends_on: [],
  allow: ["src/**"],
  out_of_scope: [],
  tests: [`test/${id}.mjs`],
  acceptance: [{ cmd: "node -e 0", why: "w" }],
  uncertain: [],
  ...extra,
});

/**
 * 基点の記録・テストの作成・承認まで済ませたリポジトリ（テストは未コミット）。
 */
async function approved(tasks = [task("T1")]) {
  const repo = makeRepo({ files: { "src/old.txt": "old\n" } });
  await verifyBaseline(repo.dir);
  for (const t of tasks.flatMap((x) => x.tests)) repo.put(t, "// test\n");
  approvePlan(repo.dir, { version: 1, run: RUN, summary: "s", request: "r", base: "main", tasks });
  return repo;
}

const log = (git) => git("log", "-1", "--format=%s%n%b").trim();
const files = (git) => git("show", "--name-status", "--format=", "HEAD").trim().split("\n");

test("tests: 全タスクの tests だけをコミットし、件名は接頭辞とラン名、帰属表記は最後の段落", async () => {
  const { dir, git, put } = await approved([task("T1"), task("T2")]);
  put("src/other.txt", "未追跡のまま残る\n");
  const r = commitRun(dir, RUN, { tests: true, prefix: "test:", trailers: ["Co-Authored-By: X <x@example.invalid>"] });
  assert.equal(r.subject, "test: r1 の受け入れテスト");
  assert.equal(r.commit, git("rev-parse", "HEAD").trim());
  assert.deepEqual(files(git), ["A\ttest/T1.mjs", "A\ttest/T2.mjs"]);
  assert.equal(log(git), "test: r1 の受け入れテスト\nCo-Authored-By: X <x@example.invalid>");
});

test("tests: どのタスクの tests も空ならコミットしない", async () => {
  const { dir, git } = await approved([task("T1", { tests: [] })]);
  const head = git("rev-parse", "HEAD").trim();
  assert.equal(commitRun(dir, RUN, { tests: true, prefix: "test:" }).commit, null);
  assert.equal(git("rev-parse", "HEAD").trim(), head);
});

test("task: post の changed から deleted を除いて add し、post が git rm した削除も含めて1コミットにする", async () => {
  const { dir, git, put } = await approved([task("T1", { delete: ["src/old.txt"] })]);
  commitRun(dir, RUN, { tests: true, prefix: "test:" });
  await verifyPre(dir, RUN, "T1");
  put("src/impl.txt", "ok\n");
  const post = await verifyPost(dir, RUN, "T1");
  assert.equal(post.ok, true, JSON.stringify(post.checks));

  const r = commitRun(dir, RUN, { task: "T1", prefix: "feat(x):" });
  assert.deepEqual(r.paths, ["src/impl.txt"]);
  assert.equal(log(git), "feat(x): T1 を作る\ntasque r1 T1");
  assert.deepEqual(files(git).sort(), ["A\tsrc/impl.txt", "D\tsrc/old.txt"]);
});

test("task: post が通っていない、post がない、余計なパスがステージにあれば何もコミットしない", async () => {
  const { dir, git, put } = await approved();
  commitRun(dir, RUN, { tests: true, prefix: "test:" });
  assert.throws(() => commitRun(dir, RUN, { task: "T1", prefix: "feat:" }), /post の結果がない/);

  await verifyPre(dir, RUN, "T1");
  put("src/impl.txt", "ok\n");
  await verifyPost(dir, RUN, "T1");
  put("src/stray.txt", "x\n");
  git("add", "--", "src/stray.txt");
  const head = git("rev-parse", "HEAD").trim();
  assert.throws(() => commitRun(dir, RUN, { task: "T1", prefix: "feat:" }), /ステージにある: src\/stray\.txt/);
  assert.equal(git("rev-parse", "HEAD").trim(), head);
  assert.throws(() => commitRun(dir, RUN, { task: "T9", prefix: "feat:" }), /タスク T9 はない/);
  assert.throws(() => commitRun(dir, RUN, { tests: true, prefix: " " }), /prefix/);
});

test("CLI: コミットしたら台帳に記録し、台帳が使えなくても exit 0 で ledger に失敗を載せる。引数が足りなければ exit 2", async () => {
  const { dir, put } = await approved();
  const ledger = mkdtempSync(join(tmpdir(), "tasque-ledger-"));
  const { CLAUDE_PROJECT_DIR, ...env } = process.env;
  const run = (ledgerDir, ...args) =>
    spawnSync(process.execPath, [CLI, "--run", RUN, ...args], { cwd: dir, env: { ...env, TASQUE_LEDGER_DIR: ledgerDir }, encoding: "utf8" });

  const ok = run(ledger, "--tests", "--prefix", "test:");
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(JSON.parse(ok.stdout).ledger.ok, true);
  assert.ok(readdirSync(ledger).length > 0);

  await verifyPre(dir, RUN, "T1");
  put("src/impl.txt", "ok\n");
  await verifyPost(dir, RUN, "T1");
  const notRoot = join(makeRepo().root, "README.md");
  const broken = run(notRoot, "--task", "T1", "--prefix", "feat:");
  assert.equal(broken.status, 0, broken.stderr);
  assert.equal(JSON.parse(broken.stdout).ledger.ok, false);
  assert.match(broken.stderr, /台帳に記録できなかった/);

  assert.equal(run(ledger, "--prefix", "feat:").status, 2);
  assert.equal(run(ledger, "--tests", "--task", "T1", "--prefix", "feat:").status, 2);
  assert.equal(run(ledger, "--tests").status, 2);
});
