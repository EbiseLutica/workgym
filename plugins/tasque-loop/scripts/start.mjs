// 使い方:
//   node start.mjs [--base <ブランチ>] [--project-confirmed]     ランを始める前の確かめ（プロジェクトディレクトリ・ワークツリー・基点・レビュワー・verify baseline）
//   node start.mjs --base <ブランチ> --base-only   人間が直した基点だけを確かめ直す
// セッションの cwd（ワークツリーのルート）で実行する。結果を JSON で標準出力に出す。
// --project-confirmed: プロジェクトディレクトリに tasque.config.json がなくても、人間がそこで正しいと確かめたので進める。
// project_dir が以降の <P>、base が契約の base、reviewer.mode がレビュワーモード。
// 人間に聞くことや止まる理由（codex が使えない、を含む）があれば ask に並べて exit 1。git のエラーは標準エラーに出して exit 2。
import { parseArgs } from "node:util";
import { startRun } from "./lib/start.mjs";

const usage = "usage: start.mjs [--base <ブランチ>] [--base-only] [--project-confirmed]";

let values;
try {
  ({ values } = parseArgs({ options: { base: { type: "string" }, "base-only": { type: "boolean" }, "project-confirmed": { type: "boolean" } } }));
} catch {
  console.error(usage);
  process.exit(2);
}
if (values["base-only"] && !values.base) {
  console.error(usage);
  process.exit(2);
}

try {
  const result = await startRun(process.cwd(), {
    envProjectDir: process.env.CLAUDE_PROJECT_DIR,
    projectConfirmed: values["project-confirmed"],
    base: values.base,
    baseOnly: values["base-only"],
  });
  for (const w of result.warnings) console.error(`⚠ ${w}`);
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.ok ? 0 : 1);
} catch (e) {
  console.error(e.message);
  process.exit(2);
}
