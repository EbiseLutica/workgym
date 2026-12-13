// 使い方: node codex-review.mjs --agent <reviewer|plan-reviewer> --tier <heavy|light> --request-file <パス> --out <パス>
// サブエージェントの代わりに、ローカルの codex CLI でレビューさせる。依頼の本文（サブエージェントのプロンプトと同じ内容）を
// ファイルで渡す。モデルはユーザー設定（~/.claude/tasque-loop.json）の reviewer.codex_models の枠で決まる。
// 成功すると最後の返答を --out に書き、そのパスを標準出力に出す。codex の失敗・タイムアウト・空の返答は exit 2。
// パスはプロジェクトからの相対か絶対。
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { artifactCollision, CODEX_AGENTS, runCodexAgent } from "./lib/codex-review.mjs";
import { cliProjectDir } from "./lib/git.mjs";
import { absolutize } from "./lib/paths.mjs";
import { CODEX_TIERS, loadUserConfig } from "./lib/user-config.mjs";

const usage = `usage: codex-review.mjs --agent <${CODEX_AGENTS.join("|")}> --tier <${CODEX_TIERS.join("|")}> --request-file <パス> --out <パス>`;

const { values } = parseArgs({
  options: {
    agent: { type: "string" },
    tier: { type: "string" },
    "request-file": { type: "string" },
    out: { type: "string" },
  },
});

if (!CODEX_AGENTS.includes(values.agent) || !CODEX_TIERS.includes(values.tier) || !values["request-file"] || !values.out) {
  console.error(usage);
  process.exit(2);
}

try {
  const projectDir = cliProjectDir();
  const model = loadUserConfig().reviewer.codex_models[values.tier];
  const requestFile = absolutize(values["request-file"], projectDir);
  const outFile = absolutize(values.out, projectDir);
  const collision = artifactCollision({ requestFile, outFile });
  if (collision) throw new Error(collision);
  const request = readFileSync(requestFile, "utf8");
  const r = await runCodexAgent({ projectDir, agent: values.agent, model, request, outFile });
  console.log(r.outFile);
} catch (e) {
  console.error(e.message);
  process.exit(2);
}
