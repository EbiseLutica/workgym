// 使い方: node amend-review.mjs --run <run> --task <id> --amendments-file <パス>
// 記録済みのレビューに、後からの却下と指摘の追加を足す。元の記録は書き換えない。
// 追記は UTF-8 の JSON 配列のファイルで渡す。{ "round", "index", "reject_reason" } か { "round", "finding" }。
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { cliProjectDir } from "./lib/git.mjs";
import { discardInputFile } from "./lib/input-file.mjs";
import { amendReview } from "./lib/review.mjs";

const usage = "usage: amend-review.mjs --run <run> --task <id> --amendments-file <パス>";

const { values } = parseArgs({
  options: { run: { type: "string" }, task: { type: "string" }, "amendments-file": { type: "string" } },
});

if (!values.run || !values.task || !values["amendments-file"]) {
  console.error(usage);
  process.exit(2);
}

try {
  const amendments = JSON.parse(readFileSync(values["amendments-file"], "utf8"));
  const projectDir = cliProjectDir();
  const entry = amendReview(projectDir, values.run, { task: values.task, amendments });
  discardInputFile(projectDir, values["amendments-file"]);
  console.log(JSON.stringify(entry));
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
