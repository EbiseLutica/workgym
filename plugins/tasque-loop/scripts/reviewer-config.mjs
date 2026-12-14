// 使い方: node reviewer-config.mjs
// ユーザー設定（~/.claude/tasque-loop.json）のレビュワーの設定を JSON で標準出力に出す。
// codex モードなら、codex CLI がサインイン済みかも確かめる。設定が不正、または codex が使えなければ exit 2。
import { reviewerSettings } from "./lib/codex-review.mjs";

try {
  console.log(JSON.stringify(reviewerSettings()));
} catch (e) {
  console.error(e.message);
  process.exit(2);
}
