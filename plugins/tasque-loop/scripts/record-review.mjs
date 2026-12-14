// 使い方: node record-review.mjs --run <run> --task <id> --round <1|2> [--decisions-file <パス>]
// collect-review.mjs が集めた指摘に扱いを付けて、ランの tasks/<id>.review-<round>.json に1回分書く。
// 扱いの決定は UTF-8 の JSON（{ "reject": [{ "no", "reason" }], "duplicate": [{ "no", "of" }] }）のファイルで渡す。
// 決定に挙げなかった指摘は、blocker・major を fix、minor・nit を carryover にする。却下も重複もなければ --decisions-file は省く。
// 集めた一覧がない、決定が不正（重い指摘を軽い指摘にまとめる、など）、決定のファイルが一覧より古い（集め直した後に
// 決め直していない）、または同じラウンドの記録がすでにあれば、何も書かず exit 1。状態の異常は exit 2。
// 記録できたら一覧と決定のファイルを消す。
import { readFileSync, statSync } from "node:fs";
import { parseArgs } from "node:util";
import { exitWith, InputError } from "./lib/errors.mjs";
import { cliProjectDir } from "./lib/git.mjs";
import { discardInputFile } from "./lib/input-file.mjs";
import { collectedFile, decideFindings, REVIEW_ROUNDS, recordReview } from "./lib/review.mjs";

const usage = "usage: record-review.mjs --run <run> --task <id> --round <1|2> [--decisions-file <パス>]";

let values;
try {
  ({ values } = parseArgs({
    options: {
      run: { type: "string" },
      task: { type: "string" },
      round: { type: "string" },
      "decisions-file": { type: "string" },
    },
  }));
} catch {
  console.error(usage);
  process.exit(2);
}

if (!values.run || !values.task || !REVIEW_ROUNDS.map(String).includes(values.round)) {
  console.error(usage);
  process.exit(2);
}

const readJson = (file, what) => {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    throw new InputError(`${what}（${file}）が読めない: ${e.message}`);
  }
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new InputError(`${file} が JSON として読めない: ${e.message}`);
  }
};

try {
  const projectDir = cliProjectDir();
  const round = Number(values.round);
  const collectedPath = collectedFile(projectDir, values.task, round);
  const collected = readJson(collectedPath, "集めた指摘の一覧。先に collect-review.mjs を実行する");
  if (collected.run !== values.run) throw new InputError(`集めた指摘の一覧は run ${collected.run} のもの`);
  const decisionsFile = values["decisions-file"];
  if (decisionsFile && statSync(decisionsFile, { throwIfNoEntry: false })?.mtimeMs < statSync(collectedPath).mtimeMs) {
    throw new InputError("扱いの決定のファイルが、集めた指摘の一覧より古い。今の一覧の番号で決め直して書き直す");
  }
  const decisions = decisionsFile ? readJson(decisionsFile, "扱いの決定") : {};
  const findings = decideFindings(collected, decisions);
  const entry = recordReview(projectDir, values.run, { task: values.task, round, findings });
  discardInputFile(projectDir, collectedPath);
  if (decisionsFile) discardInputFile(projectDir, decisionsFile);
  console.log(JSON.stringify(entry));
} catch (e) {
  exitWith(e);
}
