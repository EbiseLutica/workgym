// 使い方: node record-plan-review.mjs --report-file <パス>
// plan-reviewer の報告を読み、契約の下書きのレビュー結果として .tasque/plan.draft.plan-review.json に書く。承認（approve.mjs）のときはランの plan-review.json に移る。
// 報告は plan-reviewer が返した文章のまま（UTF-8）のファイルで渡す。codex モードなら codex-review.mjs の --out のファイルをそのまま渡す。
// 報告の形を満たさない（途中で切れた、など）か「未読:」の行があれば、何も書かず exit 1。同じ run の記録がすでにあっても exit 1。
// 読み飛ばした行は標準エラーに出す。下書きや Red 確認の結果がないなどの状態の異常は exit 2。
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { exitWith, InputError } from "./lib/errors.mjs";
import { cliProjectDir } from "./lib/git.mjs";
import { discardInputFile } from "./lib/input-file.mjs";
import { recordPlanReview } from "./lib/plan-review.mjs";
import { parsePlanReviewerReport } from "./lib/report.mjs";

const usage = "usage: record-plan-review.mjs --report-file <パス>";

let values;
try {
  ({ values } = parseArgs({
    options: {
      "report-file": { type: "string" },
    },
  }));
} catch {
  console.error(usage);
  process.exit(2);
}

if (!values["report-file"]) {
  console.error(usage);
  process.exit(2);
}

try {
  const file = values["report-file"];
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    throw new Error(`${file} が読めない: ${e.message}`);
  }
  const { findings, uncertain, unread, ignored } = parsePlanReviewerReport(text);
  for (const line of ignored) console.error(`読み飛ばした行: ${line}`);
  if (unread.length > 0) {
    throw new InputError(`plan-reviewer が読み切れなかったファイルがある。読ませ直す:\n${unread.map((p) => `- ${p}`).join("\n")}`);
  }
  const projectDir = cliProjectDir();
  const entry = recordPlanReview(projectDir, { findings, uncertain });
  discardInputFile(projectDir, file);
  console.log(JSON.stringify(entry));
} catch (e) {
  exitWith(e);
}
