import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { commitRun } from "../scripts/lib/commit.mjs";
import { approvePlan, runPaths } from "../scripts/lib/run.mjs";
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
  acceptance: [{ cmd: `node test/${id}.mjs`, why: "w" }],
  uncertain: [],
  ...extra,
});

/** 受け入れテストの中身。src/impl.txt ができるまで落ちる。 */
const CHECK = 'import { existsSync } from "node:fs";\nprocess.exit(existsSync("src/impl.txt") ? 0 : 1);\n';

/**
 * 基点の記録・テストの作成・承認まで済ませたリポジトリ（テストは退避されていて、作業ツリーにない）。
 */
async function approved(tasks = [task("T1")]) {
  const repo = makeRepo({ files: { "src/old.txt": "old\n" } });
  await verifyBaseline(repo.dir);
  for (const t of tasks.flatMap((x) => x.tests)) repo.put(t, CHECK);
  approvePlan(repo.dir, { version: 1, run: RUN, summary: "s", request: "r", base: "main", tasks });
  return repo;
}

const log = (git) => git("log", "-1", "--format=%s%n%b").trim();
const files = (git) => git("show", "--name-status", "--format=", "HEAD").trim().split("\n");

test("tests: タスクの tests だけを戻してコミットし、件名は接頭辞と title、帰属表記は最後の段落。やり直してもコミットしない", async () => {
  const { dir, git, put } = await approved([task("T1"), task("T2")]);
  assert.ok(!existsSync(join(dir, "test/T1.mjs")));
  put("src/other.txt", "未追跡のまま残る\n");
  const r = commitRun(dir, RUN, { task: "T1", tests: true, prefix: "test:", trailers: ["Co-Authored-By: X <x@example.invalid>"] });
  assert.equal(r.subject, "test: T1 を作る の受け入れテスト");
  assert.equal(r.commit, git("rev-parse", "HEAD").trim());
  assert.deepEqual(files(git), ["A\ttest/T1.mjs"]);
  assert.equal(log(git), "test: T1 を作る の受け入れテスト\ntasque r1 T1\n\nCo-Authored-By: X <x@example.invalid>");
  assert.ok(!existsSync(join(dir, "test/T2.mjs")));

  assert.equal(commitRun(dir, RUN, { task: "T1", tests: true, prefix: "test:" }).commit, null);
  assert.equal(git("rev-parse", "HEAD").trim(), r.commit);
});

test("tests: tests が空のタスクはコミットしない", async () => {
  const { dir, git } = await approved([task("T1", { tests: [], acceptance: [] })]);
  const head = git("rev-parse", "HEAD").trim();
  assert.equal(commitRun(dir, RUN, { task: "T1", tests: true, prefix: "test:" }).commit, null);
  assert.equal(git("rev-parse", "HEAD").trim(), head);
});

test("task: post の changed から deleted を除いて add し、post が git rm した削除も含めて1コミットにする", async () => {
  const { dir, git, put } = await approved([task("T1", { delete: ["src/old.txt"] })]);
  commitRun(dir, RUN, { task: "T1", tests: true, prefix: "test:" });
  await verifyPre(dir, RUN, "T1");
  put("src/impl.txt", "ok\n");
  const post = await verifyPost(dir, RUN, "T1");
  assert.equal(post.ok, true, JSON.stringify(post.checks));

  const r = commitRun(dir, RUN, { task: "T1", prefix: "feat(x):" });
  assert.deepEqual(r.paths, ["src/impl.txt"]);
  assert.equal(log(git), "feat(x): T1 を作る\ntasque r1 T1");
  assert.deepEqual(files(git).sort(), ["A\tsrc/impl.txt", "D\tsrc/old.txt"]);
});

test("task: post がない、post の後に中身や一覧が変わった、削除のステージが外れたら何もコミットしない", async () => {
  const { dir, git, put } = await approved([task("T1", { delete: ["src/old.txt"] })]);
  commitRun(dir, RUN, { task: "T1", tests: true, prefix: "test:" });
  assert.throws(() => commitRun(dir, RUN, { task: "T1", prefix: "feat:" }), /post の結果がない/);

  await verifyPre(dir, RUN, "T1");
  put("src/impl.txt", "ok\n");
  assert.equal((await verifyPost(dir, RUN, "T1")).ok, true);
  const head = git("rev-parse", "HEAD").trim();

  put("src/impl.txt", "post の後に直した\n");
  assert.throws(() => commitRun(dir, RUN, { task: "T1", prefix: "feat:" }), /post の後に作業ツリーが変わっている/);
  put("src/impl.txt", "ok\n");
  put("src/new.txt", "post の後に足した\n");
  assert.throws(() => commitRun(dir, RUN, { task: "T1", prefix: "feat:" }), /post の後に作業ツリーが変わっている/);
  git("clean", "-fq", "--", "src/new.txt");

  git("restore", "--staged", "--", "src/old.txt");
  assert.throws(() => commitRun(dir, RUN, { task: "T1", prefix: "feat:" }), /ステージにない: src\/old\.txt/);
  assert.equal(git("rev-parse", "HEAD").trim(), head);
  assert.throws(() => commitRun(dir, RUN, { task: "T9", prefix: "feat:" }), /タスク T9 はない/);
  assert.throws(() => commitRun(dir, RUN, { task: "T1", tests: true, prefix: " " }), /prefix/);
});

test("余計なパスがステージにあれば、プロジェクトの外でも、何もステージせずにコミットしない", async () => {
  const repo = makeRepo({ sub: "pkg", files: { "src/old.txt": "old\n" } });
  await verifyBaseline(repo.dir);
  repo.put("test/T1.mjs", CHECK);
  approvePlan(repo.dir, { version: 1, run: RUN, summary: "s", request: "r", base: "main", tasks: [task("T1")] });
  repo.putRoot("other/o.txt", "x\n");
  repo.git("add", "--", ":/other/o.txt");
  const head = repo.git("rev-parse", "HEAD").trim();
  assert.throws(() => commitRun(repo.dir, RUN, { task: "T1", tests: true, prefix: "test:" }), /ステージにある: \.\.\/other\/o\.txt/);
  assert.equal(repo.git("rev-parse", "HEAD").trim(), head);
  assert.equal(repo.git("diff", "--cached", "--name-only", "--", "test").trim(), "");
});

test("tests: 作業ツリーのテストが承認時と違えば退避した中身で戻す。退避したものも違えばコミットしない。--subject で件名を差し替えられる", async () => {
  const { dir, git, put } = await approved();
  put("test/T1.mjs", "// 書き換えた\n");
  const saved = join(runPaths(dir, RUN).tests, "test/T1.mjs");
  writeFileSync(saved, "// 退避先も書き換えた\n");
  const head = git("rev-parse", "HEAD").trim();
  assert.throws(() => commitRun(dir, RUN, { task: "T1", tests: true, prefix: "test:" }), /退避したテスト test\/T1\.mjs/);
  assert.equal(git("rev-parse", "HEAD").trim(), head);

  writeFileSync(saved, CHECK);
  const r = commitRun(dir, RUN, { task: "T1", tests: true, subject: "test: add acceptance tests for T1" });
  assert.equal(r.subject, "test: add acceptance tests for T1");
  assert.equal(readFileSync(join(dir, "test/T1.mjs"), "utf8"), CHECK);
  assert.equal(log(git), "test: add acceptance tests for T1\ntasque r1 T1");
});

test("CLI: コミットしたら台帳に記録し、台帳が使えなくても exit 0 で ledger に失敗を載せる。引数が足りなければ exit 2", async () => {
  const { dir, put } = await approved();
  const ledger = mkdtempSync(join(tmpdir(), "tasque-ledger-"));
  const { CLAUDE_PROJECT_DIR, ...env } = process.env;
  const run = (ledgerDir, ...args) =>
    spawnSync(process.execPath, [CLI, "--run", RUN, ...args], { cwd: dir, env: { ...env, TASQUE_LEDGER_DIR: ledgerDir }, encoding: "utf8" });

  const ok = run(ledger, "--task", "T1", "--tests", "--prefix", "test:");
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
  assert.equal(run(ledger, "--tests", "--prefix", "test:").status, 2);
  assert.equal(run(ledger, "--tests", "--task", "T1").status, 2);
});
