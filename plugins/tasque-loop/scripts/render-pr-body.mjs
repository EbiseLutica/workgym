// 使い方: node render-pr-body.mjs --run <run> --body-file <パス>
// メインエージェントが書いた PR 本文の後ろに、レビューの記録から作ったレビュー欄を足して .tasque/tmp/pr-body.md に書き、
// そのパスを標準出力に出す。レビューの記録が欠けていれば何も書かず exit 1。
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { cliProjectDir } from "./lib/git.mjs";
import { discardInputFile } from "./lib/input-file.mjs";
import { renderPrReview } from "./lib/pr-review.mjs";

const usage = "usage: render-pr-body.mjs --run <run> --body-file <パス>";

const { values } = parseArgs({ options: { run: { type: "string" }, "body-file": { type: "string" } } });

if (!values.run || !values["body-file"]) {
  console.error(usage);
  process.exit(2);
}

try {
  const projectDir = cliProjectDir();
  const body = readFileSync(values["body-file"], "utf8").trimEnd();
  const review = renderPrReview(projectDir, values.run);
  const dir = join(projectDir, ".tasque", "tmp");
  const out = join(dir, "pr-body.md");
  mkdirSync(dir, { recursive: true });
  writeFileSync(out, `${body}\n\n${review}`);
  discardInputFile(projectDir, values["body-file"]);
  console.log(out);
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
