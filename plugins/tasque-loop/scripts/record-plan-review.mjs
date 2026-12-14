// 使い方: node record-plan-review.mjs --result-file <パス>
// plan-reviewer による契約の下書きのレビュー結果を .tasque/plan.draft.plan-review.json に書く。承認（approve.mjs）のときはランの plan-review.json に移る。
// 結果は UTF-8 の JSON（{ "findings": [...], "uncertain": [...] }）のファイルで渡す。形が不正、または同じ run の記録がすでにあれば何も書かない。
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { cliProjectDir } from "./lib/git.mjs";
import { discardInputFile } from "./lib/input-file.mjs";
import { recordPlanReview } from "./lib/plan-review.mjs";

const usage = "usage: record-plan-review.mjs --result-file <パス>";

const { values } = parseArgs({
  options: {
    "result-file": { type: "string" },
  },
});

if (!values["result-file"]) {
  console.error(usage);
  process.exit(2);
}

const readResult = (file) => {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    throw new Error(`${file} が読めない: ${e.message}`);
  }
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new Error(`${file} が JSON として読めない: ${e.message}`);
  }
};

try {
  const projectDir = cliProjectDir();
  const entry = recordPlanReview(projectDir, readResult(values["result-file"]));
  discardInputFile(projectDir, values["result-file"]);
  console.log(JSON.stringify(entry));
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
