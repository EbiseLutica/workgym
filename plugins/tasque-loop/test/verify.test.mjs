import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  appendAmendment,
  appendEscalation,
  approvePlan,
  baselinePath,
  recordAnswer,
  runPaths,
} from "../scripts/lib/run.mjs";
import {
  formatRed,
  verifyBaseline,
  verifyPost,
  verifyPr,
  verifyPre,
  verifyRed,
} from "../scripts/lib/verify.mjs";
import { commitRun } from "../scripts/lib/commit.mjs";
import { examplePlan, makeRepo } from "./helpers.mjs";

const RUN = "r1";

const CHECK =
  'import { readFileSync } from "node:fs";\n' +
  'let ok = false;\ntry { ok = readFileSync("src/impl.txt", "utf8").trim() === "ok"; } catch {}\n' +
  "process.exit(ok ? 0 : 1);\n";

const task = (id, extra = {}) => ({
  id,
  title: `${id} を作る`,
  summary: "s",
  goal: "src/impl.txt に ok と書く",
  depends_on: [],
  allow: ["src/**"],
  out_of_scope: [],
  tests: ["test/check.mjs"],
  acceptance: [{ cmd: "node test/check.mjs", why: "impl.txt の中身" }],
  uncertain: [],
  ...extra,
});

/**
 * 練習用リポジトリを作り、基点の記録 → planner のテスト → 承認 → 全タスクのテストの復元とコミットまで進めた状態にする。
 * sub を指定すると、リポジトリのサブディレクトリをプロジェクトにする。
 */
async function setup({ config, tasks = [task("T1")], files = {}, sub = "" } = {}) {
  const repo = makeRepo({ sub, files: config ? { "tasque.config.json": JSON.stringify(config), ...files } : files });
  await verifyBaseline(repo.dir);
  repo.put("test/check.mjs", CHECK);
  for (const t of tasks.flatMap((x) => x.tests)) if (t !== "test/check.mjs") repo.put(t, "process.exit(1);\n");
  approvePlan(repo.dir, { version: 1, run: RUN, summary: "s", request: "impl.txt に ok と書く", base: "main", tasks });
  for (const t of tasks) commitRun(repo.dir, RUN, { task: t.id, tests: true, prefix: "test:" });
  return repo;
}

const failed = (result) => result.checks.filter((c) => !c.ok).map((c) => c.name);

test("baseline: HEAD・ブランチ・全体テストの結果を記録する", async () => {
  const { dir, git } = makeRepo();
  const r = await verifyBaseline(dir);
  assert.equal(r.ok, true);
  assert.equal(r.commit, git("rev-parse", "HEAD").trim());
  assert.equal(r.branch, "work");
  assert.equal(r.suite, null);
  assert.deepEqual(JSON.parse(readFileSync(baselinePath(dir), "utf8")).commit, r.commit);
});

test("baseline: 全体テストが落ちれば ok: false と warning", async () => {
  const { dir } = makeRepo({ files: { "tasque.config.json": JSON.stringify({ test_cmd: 'node -e "process.exit(1)"' }) } });
  const r = await verifyBaseline(dir);
  assert.equal(r.ok, false);
  assert.equal(r.suite.status, "fail");
  assert.ok(r.warnings.some((w) => w.includes("全体テストが通らない")));
});

test("baseline・red: tasque.config.json が git に無視されていれば warning（失敗にはしない）", async () => {
  const { dir, put, putRoot } = makeRepo();
  putRoot(".gitignore", ".tasque/\ntasque.config.json\n");
  put("tasque.config.json", "{}");
  const ignored = (w) => w.includes("tasque.config.json が git に無視されている");
  const r = await verifyBaseline(dir);
  assert.equal(r.ok, true);
  assert.ok(r.warnings.some(ignored));

  put("test/config.test.ts", "");
  put("test/cli.test.ts", "");
  put(".tasque/plan.draft.json", JSON.stringify(examplePlan()).replaceAll("npm test -- ", "node -e process.exit(1) "));
  assert.ok((await verifyRed(dir)).warnings.some(ignored));
});

test("pre: クリーンでテストがコミット済みなら通り、post: 正しく実装すれば通る", async () => {
  const { dir, put } = await setup();
  assert.deepEqual(failed(await verifyPre(dir, RUN, "T1")), []);
  put("src/impl.txt", "ok\n");
  const post = await verifyPost(dir, RUN, "T1");
  assert.deepEqual(failed(post), []);
  assert.deepEqual(post.diff.changed, ["src/impl.txt"]);
  assert.equal(post.diff.lines, 1);
  assert.equal(post.checks.at(-1).command.status, "pass");
});

test("pre: 未コミットの変更やテストがあれば落とし、直せばやり直せる", async () => {
  const { dir, put, git } = await setup();
  put("test/check.mjs", "process.exit(1);\n");
  const names = failed(await verifyPre(dir, RUN, "T1"));
  assert.ok(names.includes("clean_tree"));
  assert.ok(names.includes("tests_committed"));
  git("checkout", "--", "test/check.mjs");
  assert.deepEqual(failed(await verifyPre(dir, RUN, "T1")), []);
});

test("pre: 受け入れコマンドが実装前に落ちなければ red で落とし、accept_red の追補があれば通す", async () => {
  const passes = task("T1", { acceptance: [{ cmd: 'node -e "process.exit(0)"', why: "w" }] });
  const { dir } = await setup({ tasks: [passes] });
  const first = await verifyPre(dir, RUN, "T1");
  assert.deepEqual(failed(first), ['red: node -e "process.exit(0)"']);
  assert.match(first.checks.find((c) => c.name.startsWith("red:")).detail, /実装前から通った/);

  appendEscalation(dir, RUN, { task: "T1", q: "実装前から通るが進めてよいか" });
  recordAnswer(dir, RUN, { task: "T1", answer: "このまま進めてよい" });
  assert.throws(() => appendAmendment(dir, RUN, { task: "T1", kind: "accept_red", path: "test/check.mjs" }), /パスを渡さない/);
  const entry = appendAmendment(dir, RUN, { task: "T1", kind: "accept_red" });
  assert.equal(entry.path, undefined);
  assert.throws(() => appendAmendment(dir, RUN, { task: "T1", kind: "accept_red" }), /もうある/);

  const second = await verifyPre(dir, RUN, "T1");
  assert.deepEqual(failed(second), []);
  assert.match(second.checks.find((c) => c.name.startsWith("red:")).detail, /accept_red/);
});

test("pre: 受け入れコマンドが作業ツリーを変えたら clean_after_red で落とす", async () => {
  const dirty = task("T1", {
    acceptance: [{ cmd: 'node -e "require(\'fs\').writeFileSync(\'junk.txt\', \'x\'); process.exit(1)"', why: "w" }],
  });
  const { dir } = await setup({ tasks: [dirty] });
  const r = await verifyPre(dir, RUN, "T1");
  assert.deepEqual(failed(r), ["clean_after_red"]);
  assert.match(r.checks.find((c) => c.name === "clean_after_red").detail, /junk\.txt/);
});

test("pre: 通過済みのタスクにはもう一度使えない（基点を動かさない）", async () => {
  const { dir } = await setup();
  await verifyPre(dir, RUN, "T1");
  await assert.rejects(verifyPre(dir, RUN, "T1"), /通過済み/);
});

test("pre: ベースブランチの上では落とす", async () => {
  const { dir, git } = await setup();
  git("switch", "-q", "main");
  git("merge", "-q", "--ff-only", "work");
  assert.deepEqual(failed(await verifyPre(dir, RUN, "T1")), ["branch"]);
});

test("post: pre を通っていなければ例外", async () => {
  const { dir } = await setup();
  await assert.rejects(verifyPost(dir, RUN, "T1"), /pre/);
});

test("post: deny の変更・テストの変更を検出する", async () => {
  const { dir, put } = await setup({ tasks: [task("T1", { deny: ["readme.md"] })] });
  await verifyPre(dir, RUN, "T1");
  put("src/impl.txt", "ok\n");
  put("README.md", "practice\nedited\n");
  put("test/check.mjs", "process.exit(0);\n");
  const names = failed(await verifyPost(dir, RUN, "T1"));
  assert.ok(names.includes("scope"));
  assert.ok(names.includes("tests_unchanged"));
});

test("post: allow の外の変更では落とさず、diff.outside_allow に記録する（テストと宣言どおりの削除は除く）", async () => {
  const { dir, put } = await setup();
  await verifyPre(dir, RUN, "T1");
  put("src/impl.txt", "ok\n");
  put("README.md", "practice\nedited\n");
  const post = await verifyPost(dir, RUN, "T1");
  assert.deepEqual(failed(post), []);
  assert.deepEqual(post.diff.outside_allow, ["README.md"]);

  put("README.md", "practice\n");
  assert.deepEqual((await verifyPost(dir, RUN, "T1")).diff.outside_allow, []);
});

test("post・pr: 保護パス（CLAUDE.md・.claude・tasque.config.json・.gitignore）の変更は allow に関係なく scope で落とす", async () => {
  const { dir, git, put } = await setup();
  await verifyPre(dir, RUN, "T1");
  put("src/impl.txt", "ok\n");
  const guarded = ["src/Claude.md", "src/.gitignore", ".claude/settings.json", "tasque.config.json"];
  for (const f of guarded) put(f, "{}\n");
  const post = await verifyPost(dir, RUN, "T1");
  assert.deepEqual(failed(post), ["scope"]);
  for (const f of guarded) {
    assert.ok(post.checks[0].detail.includes(f), f);
    assert.ok(!post.diff.outside_allow.includes(f), f);
  }

  git("add", "-A");
  git("commit", "-q", "-m", "feat: T1 と保護パス");
  const pr = await verifyPr(dir, RUN);
  assert.deepEqual(failed(pr), ["scope"]);
  assert.match(pr.checks.find((c) => c.name === "scope").detail, /tasque\.config\.json/);
});

test("post: 他のタスクのテストの変更も検出する", async () => {
  const { dir, put } = await setup({
    tasks: [task("T1"), task("T2", { tests: ["test/other.mjs"], acceptance: [{ cmd: "node test/other.mjs", why: "T2" }] })],
  });
  await verifyPre(dir, RUN, "T1");
  put("src/impl.txt", "ok\n");
  put("test/other.mjs", "process.exit(0);\n");
  const post = await verifyPost(dir, RUN, "T1");
  assert.ok(failed(post).includes("tests_unchanged"));
  assert.match(post.checks.find((c) => c.name === "tests_unchanged").detail, /test\/other\.mjs/);
});

test("post: 受け入れコマンドが書き換えたファイルも判定に含め、そのことを残す", async () => {
  const sneaky = task("T1", {
    acceptance: [
      {
        cmd: 'node -e "const fs = require(\'fs\'); if (!fs.existsSync(\'src/impl.txt\')) process.exit(1); fs.writeFileSync(\'docs.txt\', \'x\')"',
        why: "副作用",
      },
    ],
  });
  const { dir, put } = await setup({ tasks: [sneaky] });
  await verifyPre(dir, RUN, "T1");
  put("src/impl.txt", "ok\n");
  const post = await verifyPost(dir, RUN, "T1");
  assert.deepEqual(failed(post), []);
  assert.deepEqual(post.diff.outside_allow, ["docs.txt"]);
  assert.match(post.checks[0].detail, /実行中に変更の一覧が変わった/);
  assert.deepEqual(post.diff.before_commands, ["src/impl.txt"]);

  const denied = task("T1", { ...sneaky, deny: ["docs.txt"] });
  const other = await setup({ tasks: [denied] });
  await verifyPre(other.dir, RUN, "T1");
  other.put("src/impl.txt", "ok\n");
  const post2 = await verifyPost(other.dir, RUN, "T1");
  assert.deepEqual(failed(post2), ["scope"]);
  assert.match(post2.checks[0].detail, /docs\.txt/);
});

test("post: 全体テスト（test_cmd）は走らせない", async () => {
  const { dir, put } = await setup({
    config: { test_cmd: "node -e \"process.exit(require('fs').existsSync('src/impl.txt') ? 1 : 0)\"" },
  });
  await verifyPre(dir, RUN, "T1");
  put("src/impl.txt", "ok\n");
  const post = await verifyPost(dir, RUN, "T1");
  assert.deepEqual(failed(post), []);
  assert.ok(post.checks.every((c) => !c.name.startsWith("suite")));
});

test("post: diff_exclude のファイルは diff 量に数えない", async () => {
  const { dir, put } = await setup({ config: { diff_exclude: ["src/generated/**"] } });
  await verifyPre(dir, RUN, "T1");
  put("src/impl.txt", "ok\n");
  put("src/generated/huge.txt", "x\n".repeat(100));
  const post = await verifyPost(dir, RUN, "T1");
  assert.deepEqual(failed(post), []);
  assert.equal(post.diff.lines, 1);
});

test("post: NUL を含むバイナリ扱いの変更も diff 量に数える", async () => {
  const { dir, git, put } = await setup();
  put("src/data.txt", "a\n");
  git("add", "--", "src/data.txt");
  git("commit", "-q", "-m", "既存のデータ");
  await verifyPre(dir, RUN, "T1");
  put("src/impl.txt", "ok\n");
  put("src/data.txt", "\0\n" + "hidden\n".repeat(20));
  const post = await verifyPost(dir, RUN, "T1");
  assert.equal(post.diff.lines, 1 + 1 + 21);
});

test("post: .gitattributes の -diff で diff 量を実際の行数より小さくできない", async () => {
  const { dir, git, put } = await setup();
  put(".gitattributes", "*.txt -diff\n");
  put("src/data.txt", "a\nb\n");
  git("add", "--", ".gitattributes", "src/data.txt");
  git("commit", "-q", "-m", "既存のデータと属性");
  await verifyPre(dir, RUN, "T1");
  put("src/impl.txt", "ok\n");
  put("src/data.txt", "a\nb\n" + "hidden\n".repeat(20));
  const post = await verifyPost(dir, RUN, "T1");
  assert.ok(post.diff.lines >= 1 + 20, `lines=${post.diff.lines}`);
});

test("post: 非 ASCII 名のテストの変更も検出する", async () => {
  const { dir, put } = await setup({ tasks: [task("T1", { tests: ["test/check.mjs", "test/日本語.mjs"] })] });
  await verifyPre(dir, RUN, "T1");
  put("src/impl.txt", "ok\n");
  put("test/日本語.mjs", "process.exit(0);\n");
  const post = await verifyPost(dir, RUN, "T1");
  assert.ok(failed(post).includes("tests_unchanged"));
  assert.ok(post.diff.changed.includes("test/日本語.mjs"));
});

test("pr: コミット済みなら通り、未コミットの変更があれば落とす", async () => {
  const { dir, git, put } = await setup();
  put("src/impl.txt", "ok\n");
  git("add", "--", "src/impl.txt");
  git("commit", "-q", "-m", "feat: T1");
  assert.deepEqual(failed(await verifyPr(dir, RUN)), []);

  put("src/pad.txt", "pad\n".repeat(20));
  assert.deepEqual(failed(await verifyPr(dir, RUN)), ["clean_tree"]);
});

test("pre は .tasque/current をそのタスクにし、pr は通ったら消す。pr は origin の基点の進みを base_behind に残す", async () => {
  const { dir, git, put } = await setup();
  const current = join(dir, ".tasque", "current");
  await verifyPre(dir, RUN, "T1");
  assert.deepEqual(JSON.parse(readFileSync(current, "utf8")), { run: RUN, task: "T1" });
  await assert.rejects(verifyPre(dir, RUN, "T1"), /通過済み/);
  assert.deepEqual(JSON.parse(readFileSync(current, "utf8")), { run: RUN, task: "T1" });

  const failing = await verifyPr(dir, RUN);
  assert.equal(failing.ok, false);
  assert.equal(existsSync(current), true);

  put("src/impl.txt", "ok\n");
  git("add", "--", "src/impl.txt");
  git("commit", "-q", "-m", "feat: T1");
  const noOrigin = await verifyPr(dir, RUN);
  assert.equal(noOrigin.ok, true, JSON.stringify(failed(noOrigin)));
  assert.equal(existsSync(current), false);
  assert.match(noOrigin.base_behind.error, /fetch/);

  const bare = mkdtempSync(join(tmpdir(), "tasque-origin-"));
  execFileSync("git", ["init", "-q", "--bare", bare]);
  git("remote", "add", "origin", bare);
  git("push", "-q", "origin", "main");
  git("switch", "-q", "main");
  git("commit", "-q", "--allow-empty", "-m", "main が進んだ");
  git("push", "-q", "origin", "main");
  git("switch", "-q", "work");
  assert.deepEqual((await verifyPr(dir, RUN)).base_behind, { count: 1 });
});

test("pr: 承認時の基点コミットを使う（main が進んでも差分を見失わない）", async () => {
  const { dir, git, put } = await setup();
  put("src/impl.txt", "ok\n" );
  put("src/pad.txt", "pad\n".repeat(20));
  git("add", "--", "src/impl.txt", "src/pad.txt");
  git("commit", "-q", "-m", "feat: T1");
  git("branch", "-f", "main", "HEAD");
  const pr = await verifyPr(dir, RUN);
  assert.deepEqual(failed(pr), []);
  assert.ok(pr.diff.changed.includes("src/pad.txt"));
});

test("pr: どのタスクの allow にも一致しない変更は落とさず、diff.outside_allow に記録する", async () => {
  const { dir, git, put } = await setup();
  put("src/impl.txt", "ok\n");
  put("docs/note.md", "memo\n");
  git("add", "--", "src/impl.txt", "docs/note.md");
  git("commit", "-q", "-m", "feat: T1");
  const pr = await verifyPr(dir, RUN);
  assert.deepEqual(failed(pr), []);
  assert.deepEqual(pr.diff.outside_allow, ["docs/note.md"]);
});

test("pr: 全体テストと全タスクの受け入れコマンドを走らせ、落ちたら検出する", async () => {
  const { dir, git, put } = await setup({ config: { test_cmd: "node test/suite.mjs" }, files: {
    "test/suite.mjs": 'import { existsSync } from "node:fs";\nprocess.exit(existsSync("src/broken.txt") ? 1 : 0);\n',
  } });
  put("src/impl.txt", "ok\n");
  git("add", "--", "src/impl.txt");
  git("commit", "-q", "-m", "feat: T1");
  const pr = await verifyPr(dir, RUN);
  assert.deepEqual(failed(pr), []);
  assert.deepEqual(
    pr.checks.filter((c) => c.command).map((c) => c.name),
    ["suite: node test/suite.mjs", "acceptance: T1: node test/check.mjs"],
  );

  put("src/broken.txt", "x\n");
  put("src/impl.txt", "ng\n");
  git("add", "--", "src/broken.txt", "src/impl.txt");
  git("commit", "-q", "-m", "壊す");
  assert.deepEqual(failed(await verifyPr(dir, RUN)), ["suite: node test/suite.mjs", "acceptance: T1: node test/check.mjs"]);
});

test("pr: 承認後に書き換えられたテストを検出する", async () => {
  const { dir, git, put } = await setup();
  put("src/impl.txt", "ok\n");
  put("test/check.mjs", "process.exit(0);\n");
  git("add", "--", "src/impl.txt", "test/check.mjs");
  git("commit", "-q", "-m", "テストもいじる");
  assert.deepEqual(failed(await verifyPr(dir, RUN)), ["tests_intact"]);
});

test("monorepo: プロジェクト外の変更はスコープ違反、.tasque はサブディレクトリでも除く、cwd でコマンドを走らせる", async () => {
  const t1 = task("T1", {
    acceptance: [
      { cmd: "node test/check.mjs", why: "impl.txt の中身" },
      { cmd: 'node -e "process.exit(require(\'fs\').existsSync(\'impl.txt\') ? 0 : 1)"', cwd: "src", why: "cwd" },
    ],
  });
  const { dir, git, put, putRoot } = await setup({ sub: "packages/app", tasks: [t1], files: { "src/.keep": "" } });
  await verifyPre(dir, RUN, "T1");
  put("src/impl.txt", "ok\n");
  assert.deepEqual(failed(await verifyPost(dir, RUN, "T1")).length, 0, "within project");
  assert.ok(existsSync(join(dir, ".tasque")));

  putRoot("other/x.txt", "x\n");
  const post = await verifyPost(dir, RUN, "T1");
  assert.deepEqual(failed(post), ["scope"]);
  assert.ok(post.diff.changed.includes("../../other/x.txt"));

  git("add", "--", "src/impl.txt", "../../other/x.txt");
  git("commit", "-q", "-m", "feat: T1 と外の変更");
  assert.deepEqual(failed(await verifyPr(dir, RUN)), ["scope"]);
  rmSync(join(dir, "..", "..", "other"), { recursive: true });
});

test("red: fail だけを Red とし、通った・壊れている・タイムアウトは warning にする", async () => {
  const { dir, put } = makeRepo({ files: { "tasque.config.json": JSON.stringify({ command_timeout_sec: 1 }) } });
  put("test/config.test.ts", "");
  put("test/cli.test.ts", "");
  const plan = examplePlan();
  plan.tasks[0].acceptance = [
    { cmd: 'node -e "process.exit(1)"', why: "落ちる" },
    { cmd: "tasque_no_such_command_xyz", why: "壊れている" },
  ];
  plan.tasks[1].acceptance = [
    { cmd: "node -e 0", why: "最初から通る" },
    { cmd: 'node -e "setTimeout(() => {}, 10000)"', why: "終わらない" },
  ];
  put(".tasque/plan.draft.json", JSON.stringify(plan));

  const red = await verifyRed(dir);
  assert.deepEqual(
    red.results.map((r) => [r.task, r.status, r.red]),
    [
      ["T1", "fail", true],
      ["T1", "broken", false],
      ["T2", "pass", false],
      ["T2", "timeout", false],
    ],
  );
  assert.equal(red.warnings.length, 3);
  assert.match(red.digest, /^[0-9a-f]{64}$/);
  assert.equal(JSON.parse(readFileSync(join(dir, ".tasque", "plan.draft.red.json"), "utf8")).warnings.length, 3);

  const text = formatRed(red);
  assert.match(text, /T1: `node -e "process\.exit\(1\)"` — ✖ Red（exit 1）/);
  assert.match(text, /T1: `tasque_no_such_command_xyz` — ⚠ 壊れている/);
  assert.match(text, /T2: `node -e 0` — ⚠ 実装前から通った/);
  assert.match(text, /— ⏱ タイムアウト/);
});

test("red: 実行中に下書きかテストが書き換えられたらハッシュを残さない", async () => {
  const { dir, put } = makeRepo();
  put("test/config.test.ts", "");
  put("test/cli.test.ts", "");
  const plan = examplePlan();
  plan.tasks[0].acceptance = [
    { cmd: 'node -e "require(\'fs\').writeFileSync(\'test/cli.test.ts\', \'x\'); process.exit(1)"', why: "書き換える" },
  ];
  put(".tasque/plan.draft.json", JSON.stringify(plan));
  const red = await verifyRed(dir);
  assert.equal(red.digest, null);
  assert.ok(red.warnings.some((w) => w.includes("書き換えられた")));
});

test("red: 下書きの契約が不正なら例外", async () => {
  const { dir, put } = makeRepo();
  put(".tasque/plan.draft.json", JSON.stringify({ version: 1 }));
  await assert.rejects(verifyRed(dir), /下書きの契約が不正/);
});

test("post: Windows で扱えない名前のファイルができたら portable_names で落とす（POSIX でだけ作れる）", { skip: process.platform === "win32" }, async () => {
  const { dir, put } = await setup();
  await verifyPre(dir, RUN, "T1");
  put("src/impl.txt", "ok\n");
  put("src/a\\b.txt", "x\n");
  put("src/con.txt", "x\n");
  const post = await verifyPost(dir, RUN, "T1");
  assert.deepEqual(failed(post), ["portable_names"]);
  assert.match(post.checks.find((c) => c.name === "portable_names").detail, /a\\b\.txt.*con\.txt/s);
});

test("post: 普通の名前なら portable_names は通る", async () => {
  const { dir, put } = await setup();
  await verifyPre(dir, RUN, "T1");
  put("src/impl.txt", "ok\n");
  const post = await verifyPost(dir, RUN, "T1");
  assert.equal(post.checks.find((c) => c.name === "portable_names").ok, true);
});

const OLD = "line\n".repeat(200);

test("delete: pre は消さず、post が受け入れコマンドの前に消して、削除を差分の量に数えずに記録する", async () => {
  const t = task("T1", {
    delete: ["src/old.txt"],
    acceptance: [{ cmd: 'node -e "process.exit(require(\'fs\').existsSync(\'src/old.txt\') ? 1 : 0)"', why: "消えている" }],
  });
  const { dir, put, git } = await setup({ tasks: [t], files: { "src/old.txt": OLD } });
  assert.deepEqual(failed(await verifyPre(dir, RUN, "T1")), []);
  assert.ok(existsSync(join(dir, "src", "old.txt")));

  put("src/impl.txt", "ok\n");
  const post = await verifyPost(dir, RUN, "T1");
  assert.deepEqual(failed(post), []);
  assert.equal(existsSync(join(dir, "src", "old.txt")), false);
  assert.equal(post.diff.lines, 1);
  assert.equal(post.diff.files, 1);
  assert.deepEqual(post.diff.deleted, ["src/old.txt"]);
  assert.ok(post.diff.changed.includes("src/old.txt"));
  assert.match(git("status", "--porcelain", "--", "src/old.txt"), /^D /);

  assert.deepEqual(failed(await verifyPost(dir, RUN, "T1")), []);
});

test("delete: 消す予定のファイルを implementer が編集していても、post は宣言どおりに消す", async () => {
  const t = task("T1", { delete: ["src/old.txt"] });
  const { dir, put } = await setup({ tasks: [t], files: { "src/old.txt": OLD } });
  await verifyPre(dir, RUN, "T1");
  put("src/old.txt", "edited\n");
  put("src/impl.txt", "ok\n");
  assert.deepEqual(failed(await verifyPost(dir, RUN, "T1")), []);
  assert.equal(existsSync(join(dir, "src", "old.txt")), false);
});

test("delete: 大文字小文字だけ違う名前の新しいファイルは、作り直しに数えない", async () => {
  const t = task("T1", { delete: ["src/Old.txt"] });
  const { dir, put } = await setup({ tasks: [t], files: { "src/Old.txt": OLD } });
  await verifyPre(dir, RUN, "T1");
  put("src/impl.txt", "ok\n");
  assert.deepEqual(failed(await verifyPost(dir, RUN, "T1")), []);
  put("src/old.txt", "renamed\n");
  const post = await verifyPost(dir, RUN, "T1");
  assert.deepEqual(failed(post), []);
  assert.ok(post.diff.changed.includes("src/old.txt"));
});

test("delete: 追跡済みでないファイルは pre で落とし、何も消さない", async () => {
  const t = task("T1", { delete: ["src/old.txt"] });
  const { dir, put, git } = await setup({ tasks: [t] });
  put("src/old.txt", OLD);
  put(".gitignore", ".tasque/\nsrc/old.txt\n");
  git("add", ".gitignore");
  git("commit", "-q", "-m", "ignore");
  assert.deepEqual(failed(await verifyPre(dir, RUN, "T1")), ["delete_tracked"]);
  assert.ok(existsSync(join(dir, "src", "old.txt")));
});

test("delete: 宣言のない削除は allow に一致していても scope で落とす", async () => {
  const { dir, put } = await setup({ files: { "src/old.txt": OLD } });
  await verifyPre(dir, RUN, "T1");
  rmSync(join(dir, "src", "old.txt"));
  put("src/impl.txt", "ok\n");
  const post = await verifyPost(dir, RUN, "T1");
  assert.ok(failed(post).includes("scope"));
  assert.deepEqual(post.diff.deleted, []);
});

test("delete: post が消したファイルを作り直すと delete_done で落とす", async () => {
  const t = task("T1", { delete: ["src/old.txt"] });
  const { dir, put } = await setup({ tasks: [t], files: { "src/old.txt": OLD } });
  await verifyPre(dir, RUN, "T1");
  put("src/impl.txt", "ok\n");
  assert.deepEqual(failed(await verifyPost(dir, RUN, "T1")), []);
  put("src/old.txt", OLD);
  assert.deepEqual(failed(await verifyPost(dir, RUN, "T1")), ["delete_done"]);
});

test("delete: pr は契約どおりの削除を差分の量に数えず、宣言のない削除を scope で落とす", async () => {
  const t = task("T1", { delete: ["src/old.txt"] });
  const { dir, git, put } = await setup({
    tasks: [t],
    files: { "src/old.txt": OLD, "src/keep.txt": OLD },
  });
  await verifyPre(dir, RUN, "T1");
  put("src/impl.txt", "ok\n");
  await verifyPost(dir, RUN, "T1");
  git("add", "--", "src/impl.txt");
  git("commit", "-q", "-m", "feat: T1");
  const pr = await verifyPr(dir, RUN);
  assert.deepEqual(failed(pr), []);
  assert.deepEqual(pr.diff.deleted, ["src/old.txt"]);
  assert.equal(pr.diff.lines, 1 + CHECK.split("\n").length - 1);

  git("rm", "-q", "src/keep.txt");
  git("commit", "-q", "-m", "宣言のない削除");
  assert.ok(failed(await verifyPr(dir, RUN)).includes("scope"));
});

/**
 * T1 にエスカレーションを1件立てて回答し、その回答で例外を追補する。
 */
function amend(dir, kind, path) {
  appendEscalation(dir, RUN, { task: "T1", q: `${path} を変えたい` });
  recordAnswer(dir, RUN, { task: "T1", answer: "いいよ" });
  const escalation = JSON.parse(readFileSync(runPaths(dir, RUN).escalations, "utf8")).length;
  return appendAmendment(dir, RUN, { task: "T1", kind, path, escalation });
}

test("追補 delete: 人間が許した削除は post が消し、post・pr で宣言どおりの削除として扱う", async () => {
  const { dir, put, git } = await setup({ files: { "src/old.txt": OLD } });
  await verifyPre(dir, RUN, "T1");
  put("src/impl.txt", "ok\n");
  amend(dir, "delete", "src/old.txt");
  const post = await verifyPost(dir, RUN, "T1");
  assert.deepEqual(failed(post), []);
  assert.equal(existsSync(join(dir, "src", "old.txt")), false);
  assert.deepEqual(post.diff.deleted, ["src/old.txt"]);
  assert.deepEqual(post.amendments.map((a) => a.path), ["src/old.txt"]);

  git("add", "--", "src/impl.txt");
  git("commit", "-q", "-m", "feat: T1");
  const pr = await verifyPr(dir, RUN);
  assert.deepEqual(failed(pr), []);
  assert.deepEqual(pr.diff.deleted, ["src/old.txt"]);
});

test("追補 edit_denied: 人間が許した deny のファイルだけ、post の scope で落とさない", async () => {
  const { dir, put } = await setup({ tasks: [task("T1", { deny: ["src/locked/**"] })] });
  await verifyPre(dir, RUN, "T1");
  put("src/impl.txt", "ok\n");
  put("src/locked/a.txt", "a\n");
  put("src/locked/b.txt", "b\n");
  amend(dir, "edit_denied", "src/locked/a.txt");
  const post = await verifyPost(dir, RUN, "T1");
  assert.deepEqual(failed(post), ["scope"]);
  assert.match(post.checks.find((c) => c.name === "scope").detail, /^範囲外: src\/locked\/b\.txt$/);
});

test("追補 edit_test: 人間が許したテストの編集は post の tests_unchanged と pr の tests_intact で落とさない", async () => {
  const { dir, put, git } = await setup();
  await verifyPre(dir, RUN, "T1");
  put("src/impl.txt", "ok\n");
  put("test/check.mjs", `${CHECK}// fixed\n`);
  assert.ok(failed(await verifyPost(dir, RUN, "T1")).includes("tests_unchanged"));
  amend(dir, "edit_test", "test/check.mjs");
  assert.deepEqual(failed(await verifyPost(dir, RUN, "T1")), []);
  git("add", "--", "src/impl.txt", "test/check.mjs");
  git("commit", "-q", "-m", "feat: T1");
  assert.deepEqual(failed(await verifyPr(dir, RUN)), []);
});

test("テストのないタスク: 契約・Red 確認・承認・pre・post・pr がテストのコミットなしで通る", async () => {
  const t = task("T1", { allow: ["docs/**"], tests: [], acceptance: [], goal: "docs/guide.md に導入手順を足す" });
  const plan = { version: 1, run: RUN, summary: "s", request: "導入手順を書く", base: "main", tasks: [t] };
  const { dir, put, git } = makeRepo({ files: { "docs/guide.md": "# guide\n" } });
  await verifyBaseline(dir);
  put(".tasque/plan.draft.json", JSON.stringify(plan));
  const red = await verifyRed(dir);
  assert.deepEqual(red.results, []);
  assert.deepEqual(red.warnings, []);
  approvePlan(dir, plan);

  assert.deepEqual(failed(await verifyPre(dir, RUN, "T1")), []);
  put("docs/guide.md", "# guide\n\n導入手順\n");
  assert.deepEqual(failed(await verifyPost(dir, RUN, "T1")), []);
  git("add", "--", "docs/guide.md");
  git("commit", "-q", "-m", "docs: T1");
  assert.deepEqual(failed(await verifyPr(dir, RUN)), []);
});
