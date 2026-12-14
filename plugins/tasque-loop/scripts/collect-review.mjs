// 使い方: node collect-review.mjs --run <run> --task <id> --round <1|2> --report 要件=<パス> --report 正確性=<パス> --report 整合=<パス>
// 1ラウンド分の reviewer の報告を読み、通し番号を付けた指摘の一覧を .tasque/tmp/review-<id>-<round>.collected.json に書いて、
// 一覧を JSON で標準出力に出す。続けて record-review.mjs で扱いを決めて記録する。
// 報告は reviewer が返した文章のまま（UTF-8）のファイルで渡す。codex モードなら codex-review.mjs の --out のファイルをそのまま渡す。
// 報告が揃っていない、形を満たさない（途中で切れた、など）、または「未読:」の行があれば、やり直させる観点を出して exit 1。
// 一覧を書けたら、.tasque/tmp の中の報告ファイルは消す。読み飛ばした行は標準エラーに出す。
// 集め直すと、前の一覧は消える（先に消してから読むので、失敗しても古い一覧は残らない）。
// 承認済みのランがない、タスクがないなどの状態の異常は exit 2。
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { exitWith, InputError } from "./lib/errors.mjs";
import { cliProjectDir } from "./lib/git.mjs";
import { discardInputFile } from "./lib/input-file.mjs";
import { collectReview, REVIEW_ROUNDS } from "./lib/review.mjs";

const usage =
  "usage: collect-review.mjs --run <run> --task <id> --round <1|2> --report 要件=<パス> --report 正確性=<パス> --report 整合=<パス>";

let values;
try {
  ({ values } = parseArgs({
    options: {
      run: { type: "string" },
      task: { type: "string" },
      round: { type: "string" },
      report: { type: "string", multiple: true },
    },
  }));
} catch {
  console.error(usage);
  process.exit(2);
}

const pairs = (values.report ?? []).map((arg) => {
  const at = arg.indexOf("=");
  return at > 0 ? [arg.slice(0, at), arg.slice(at + 1)] : null;
});
if (!values.run || !values.task || !REVIEW_ROUNDS.map(String).includes(values.round) || pairs.length === 0 || pairs.includes(null)) {
  console.error(usage);
  process.exit(2);
}

try {
  const reports = {};
  for (const [perspective, file] of pairs) {
    if (perspective in reports) throw new Error(`${perspective} の報告が2つある`);
    try {
      reports[perspective] = readFileSync(file, "utf8");
    } catch (e) {
      throw new InputError(`${file} が読めない: ${e.message}`);
    }
  }
  const projectDir = cliProjectDir();
  const { ignored, ...collected } = collectReview(projectDir, values.run, {
    task: values.task,
    round: Number(values.round),
    reports,
  });
  for (const line of ignored) console.error(`読み飛ばした行: ${line}`);
  for (const [, file] of pairs) discardInputFile(projectDir, file);
  console.log(JSON.stringify(collected.findings, null, 2));
} catch (e) {
  exitWith(e);
}
