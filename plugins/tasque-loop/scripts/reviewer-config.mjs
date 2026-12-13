// 使い方: node reviewer-config.mjs
// ユーザー設定（~/.claude/tasque-loop.json）のレビュワーの設定を JSON で標準出力に出す。
// codex モードなら、codex CLI がサインイン済みかも確かめる。設定が不正、または codex が使えなければ exit 2。
import { spawnSync } from "node:child_process";
import { CODEX_LAUNCH_DIR } from "./lib/codex-review.mjs";
import { loadUserConfig, userConfigPath } from "./lib/user-config.mjs";

try {
  const { reviewer } = loadUserConfig();
  if (reviewer.mode === "codex") {
    const r = spawnSync("codex login status", { cwd: CODEX_LAUNCH_DIR, shell: true, encoding: "utf8", windowsHide: true });
    if (r.error || r.status !== 0) {
      const detail = (r.error?.message || r.stderr || r.stdout || "").trim();
      throw new Error(`reviewer.mode が codex だが、codex CLI が使えないかサインインしていない（codex login status: exit ${r.status}）\n${detail}`);
    }
  }
  console.log(JSON.stringify({ file: userConfigPath(), ...reviewer }));
} catch (e) {
  console.error(e.message);
  process.exit(2);
}
