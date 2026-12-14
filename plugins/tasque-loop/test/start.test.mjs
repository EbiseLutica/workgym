import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isSameDir } from "../scripts/lib/paths.mjs";
import { startRun } from "../scripts/lib/start.mjs";
import { makeRepo } from "./helpers.mjs";

const CLI = fileURLToPath(new URL("../scripts/start.mjs", import.meta.url));

/**
 * tasque.config.json をコミットしたリポジトリと、そこから切ったリンクされたワークツリー（ブランチ wt）。
 * origin を付けると、裸のリポジトリに main を push して origin/HEAD を main にする。
 */
function setup({ config = true, origin = false, sub = "" } = {}) {
  const files = config ? { "tasque.config.json": "{}\n" } : { "a.txt": "a\n" };
  const repo = makeRepo({ files, sub });
  if (origin) {
    const bare = mkdtempSync(join(tmpdir(), "tasque-origin-"));
    execFileSync("git", ["init", "-q", "--bare", bare]);
    repo.git("remote", "add", "origin", bare);
    repo.git("push", "-q", "origin", "main");
    repo.git("fetch", "-q", "origin");
    repo.git("remote", "set-head", "origin", "main");
  }
  const wt = join(mkdtempSync(join(tmpdir(), "tasque-wt-")), "wt");
  execFileSync("git", ["worktree", "add", "-q", "-b", "wt", wt, "main"], { cwd: repo.root });
  return { ...repo, wt, project: sub ? join(wt, sub) : wt };
}

const passing = async () => ({ ok: true, warnings: [] });
const opts = (extra = {}) => ({ reviewer: () => ({ mode: "claude" }), baseline: passing, ...extra });

test("ワークツリーのルートで、origin/HEAD を基点の候補にし、baseline まで済ませる", async () => {
  const { wt } = setup({ origin: true });
  const r = await startRun(wt, opts({ baseline: async () => ({ ok: true, warnings: ["w"] }) }));
  assert.deepEqual(r.ask, []);
  assert.equal(r.ok, true);
  assert.equal(r.project_dir, wt);
  assert.deepEqual([r.base, r.base_ref], ["main", "refs/remotes/origin/main"]);
  assert.deepEqual(r.reviewer, { mode: "claude" });
  assert.deepEqual(r.warnings, ["w"]);
});

test("origin がなければ、--base のブランチをローカルで引く。origin/HEAD も --base もなければ聞く", async () => {
  const { wt } = setup();
  const explicit = await startRun(wt, opts({ base: "main" }));
  assert.equal(explicit.ok, true, explicit.ask.join("\n"));
  assert.equal(explicit.base_ref, "refs/heads/main");

  const missing = await startRun(wt, opts());
  assert.equal(missing.ok, false);
  assert.match(missing.ask.join("\n"), /origin\/HEAD がない/);
  assert.equal(missing.baseline, undefined);

  const unknown = await startRun(wt, opts({ base: "nope" }));
  assert.match(unknown.ask.join("\n"), /nope が origin にもローカルにもない/);
});

test("HEAD が基点の子孫でなければ聞く", async () => {
  const repo = setup();
  repo.git("switch", "-q", "main");
  repo.git("commit", "-q", "--allow-empty", "-m", "main だけに進んだ");
  const r = await startRun(repo.wt, opts({ base: "main" }));
  assert.match(r.ask.join("\n"), /子孫ではない/);
});

test("リンクされたワークツリーでない・未コミットの変更がある場合は、開き直すよう伝え、baseline を走らせない", async () => {
  const repo = setup();
  let ran = false;
  const r = await startRun(repo.dir, opts({ base: "main", baseline: async () => ((ran = true), { ok: true }) }));
  assert.match(r.ask.join("\n"), /リンクされたワークツリーの中ではない.*開き直す/);
  assert.equal(ran, false);

  writeFileSync(join(repo.wt, "x.txt"), "x");
  assert.match((await startRun(repo.wt, opts({ base: "main" }))).ask.join("\n"), /コミットされていない変更/);
});

test("プロジェクトに tasque.config.json がなければ聞く。人間が確かめたら --project-confirmed で進める", async () => {
  const noConfig = setup({ config: false });
  const r = await startRun(noConfig.wt, opts({ base: "main" }));
  assert.match(r.ask.join("\n"), /tasque\.config\.json がない/);
  const confirmed = await startRun(noConfig.wt, opts({ base: "main", projectConfirmed: true }));
  assert.equal(confirmed.ok, true, confirmed.ask.join("\n"));
});

test("プロジェクトディレクトリはフックや CLI と同じく決める: セッションを開いた場所のオフセットをワークツリーにも当てる", async () => {
  const mono = setup({ sub: "pkg" });
  const s = await startRun(mono.wt, opts({ base: "main", envProjectDir: mono.dir }));
  assert.equal(s.ok, true, s.ask.join("\n"));
  assert.ok(isSameDir(s.project_dir, mono.project), `${s.project_dir} と ${mono.project}`);

  const root = await startRun(mono.project, opts({ base: "main", envProjectDir: mono.root }));
  assert.match(root.ask.join("\n"), /tasque\.config\.json がない/);
});

test("聞くことがあればレビュワーの確認をしない。レビュワーの設定が使えなければ聞く", async () => {
  const { wt } = setup();
  let called = false;
  const r = await startRun(wt, opts({ base: "nope", reviewer: () => ((called = true), {}) }));
  assert.equal(r.ok, false);
  assert.equal(called, false);

  const broken = await startRun(wt, opts({ base: "main", reviewer: () => { throw new Error("codex にサインインしていない"); } }));
  assert.match(broken.ask.join("\n"), /レビュワーの設定を使えない: codex にサインインしていない/);
  assert.equal(broken.baseline, undefined);
});

test("基点で全体テストが落ちれば聞く", async () => {
  const { wt } = setup();
  const r = await startRun(wt, opts({ base: "main", baseline: async () => ({ ok: false, warnings: [] }) }));
  assert.match(r.ask.join("\n"), /全体テストが落ちる/);
});

test("baseOnly は基点だけを確かめ、未コミットの変更があってもよい", async () => {
  const { wt } = setup();
  writeFileSync(join(wt, "x.txt"), "x");
  let called = false;
  const r = await startRun(wt, opts({ base: "main", baseOnly: true, reviewer: () => ((called = true), {}) }));
  assert.equal(r.ok, true, r.ask.join("\n"));
  assert.equal(called, false);
  assert.equal(r.baseline, undefined);
});

test("CLI: 結果を JSON で出し、聞くことがあれば exit 1、--base-only に --base がなければ exit 2", () => {
  const { wt } = setup();
  const { CLAUDE_PROJECT_DIR, ...env } = process.env;
  const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: wt, env, encoding: "utf8" });
  const ok = run("--base", "main", "--base-only");
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(JSON.parse(ok.stdout).base, "main");
  const ask = run("--base", "nope", "--base-only");
  assert.equal(ask.status, 1);
  assert.equal(run("--base-only").status, 2);
});
