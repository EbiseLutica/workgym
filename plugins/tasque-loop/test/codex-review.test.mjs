import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { artifactCollision, buildCodexPrompt, CODEX_LAUNCH_DIR, codexCommand } from "../scripts/lib/codex-review.mjs";
import { DEFAULT_CODEX_MODELS, loadUserConfig, userConfigPath } from "../scripts/lib/user-config.mjs";

const CONFIG_CLI = fileURLToPath(new URL("../scripts/reviewer-config.mjs", import.meta.url));

/**
 * ユーザー設定を置く一時ディレクトリ。json を渡すとその内容で tasque-loop.json を書く。
 */
function configDir(json) {
  const dir = mkdtempSync(join(tmpdir(), "tasque-user-"));
  if (json !== undefined) writeFileSync(join(dir, "tasque-loop.json"), typeof json === "string" ? json : JSON.stringify(json));
  return { CLAUDE_CONFIG_DIR: dir };
}

test("ユーザー設定のパスは CLAUDE_CONFIG_DIR の下", () => {
  const env = configDir();
  assert.equal(userConfigPath(env), join(env.CLAUDE_CONFIG_DIR, "tasque-loop.json"));
});

test("ユーザー設定がなければ claude モードで、codex のモデルは既定値", () => {
  assert.deepEqual(loadUserConfig(configDir()), { reviewer: { mode: "claude", codex_models: DEFAULT_CODEX_MODELS } });
});

test("codex のモデルは枠ごとに上書きでき、省いた枠は既定値", () => {
  const { reviewer } = loadUserConfig(configDir({ reviewer: { mode: "codex", codex_models: { light: "gpt-6.1-sol" } } }));
  assert.deepEqual(reviewer, { mode: "codex", codex_models: { heavy: DEFAULT_CODEX_MODELS.heavy, light: "gpt-6.1-sol" } });
});

test("不正なユーザー設定は例外", () => {
  for (const bad of [
    "{",
    { reviewer: [] },
    { reviewer: { mode: "gemini" } },
    { reviewer: { codex_models: { medium: "x" } } },
    { reviewer: { codex_models: { heavy: "" } } },
    { reviewer: { codex_models: { heavy: "gpt & calc" } } },
  ]) {
    assert.throws(() => loadUserConfig(configDir(bad)), undefined, JSON.stringify(bad));
  }
});

test("reviewer-config.mjs は claude モードの設定を JSON で出す", () => {
  const env = { ...process.env, ...configDir() };
  const r = spawnSync(process.execPath, [CONFIG_CLI], { env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).mode, "claude");
});

test("reviewer-config.mjs は不正な設定で exit 2", () => {
  const env = { ...process.env, ...configDir({ reviewer: { mode: "x" } }) };
  const r = spawnSync(process.execPath, [CONFIG_CLI], { env, encoding: "utf8" });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /reviewer\.mode/);
});

test("codex のプロンプトはエージェントの定義（frontmatter なし）と依頼を含む", () => {
  const prompt = buildCodexPrompt("reviewer", "資料: /p/.tasque/tmp/review.md\n観点: 正確性\n");
  assert.doesNotMatch(prompt, /^---$/m);
  assert.match(prompt, /<重大度> \| <ファイル:行> \| <問題> \| <修正案>/);
  assert.match(prompt, /観点: 正確性/);
  assert.ok(prompt.indexOf("# エージェントの定義") < prompt.indexOf("# 依頼"));
});

test("codex で動かせないエージェントは例外", () => {
  assert.throws(() => buildCodexPrompt("implementer", "x"));
});

test("codex のコマンドは読み取り専用でセッションを残さず、パスとモデルを引用する", () => {
  const args = { projectDir: "C:\\a b\\p", model: "gpt-6.2-sol", promptFile: "C:\\a b\\in.md", outFile: "C:\\a b\\out.md" };
  const win = codexCommand({ ...args, platform: "win32" });
  assert.match(win, /--sandbox read-only/);
  assert.match(win, /--ephemeral/);
  assert.match(win, /--cd "C:\\a b\\p"/);
  assert.match(win, /--model "gpt-6.2-sol"/);
  assert.match(win, /--output-last-message "C:\\a b\\out.md"/);
  assert.match(win, /- < "C:\\a b\\in.md"$/);
  assert.throws(() => codexCommand({ ...args, projectDir: "C:\\100%", platform: "win32" }));

  const posix = codexCommand({ ...args, projectDir: "/tmp/it's", platform: "linux" });
  assert.match(posix, /--cd '\/tmp\/it'\\''s'/);
});

test("依頼のファイルと出力・プロンプトのパスが重なれば理由を返す", () => {
  const d = join(tmpdir(), "x");
  assert.equal(artifactCollision({ requestFile: join(d, "a.request.md"), outFile: join(d, "a.out.md") }), null);
  assert.ok(artifactCollision({ requestFile: join(d, "a.md"), outFile: join(d, "A.md") }));
  assert.ok(artifactCollision({ requestFile: join(d, "r.prompt.md"), outFile: join(d, "r.md") }));
});

test("codex はプロジェクトではなくプラグインのディレクトリから起動する", () => {
  assert.ok(existsSync(join(CODEX_LAUNCH_DIR, "agents", "reviewer.md")));
});
