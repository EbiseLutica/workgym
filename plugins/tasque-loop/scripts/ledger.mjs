// 使い方: node ledger.mjs --run <run> [--note-file <パス>]
// 承認済みのランを台帳の <プロジェクト>/<run>/ に書き、台帳のリポジトリにそのランのパスだけをコミットする。
// raw/ は .tasque/runs/<run>/ の写しで、呼ぶたびに今の内容に置き換える。record.json は raw/ から作る集計。
// --note-file を渡すと、その文章（UTF-8 の Markdown）をランの notes.md に追記してから記録する。台帳では raw/notes.md に入る。
// 記録に変化がなければコミットせず、その旨を出して exit 0。
// 台帳は TASQUE_LEDGER_DIR、なければ ~/.tasque/ledger。なければ作って git init する（remote は足さない）。
// 承認済みのランが読めない、ノートが読めないか空、台帳の場所が使えない、または台帳へのコミットに失敗したときは exit 1。
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { cliProjectDir } from "./lib/git.mjs";
import { discardInputFile } from "./lib/input-file.mjs";
import { ledgerDir, writeRun } from "./lib/ledger.mjs";
import { appendNote } from "./lib/run.mjs";

const usage = "usage: ledger.mjs --run <run> [--note-file <パス>]";

const { values } = parseArgs({
  options: {
    run: { type: "string" },
    "note-file": { type: "string" },
  },
});

if (!values.run) {
  console.error(usage);
  process.exit(2);
}

const noteFile = values["note-file"];
let noted = false;
try {
  const projectDir = cliProjectDir();
  if (noteFile !== undefined) {
    appendNote(projectDir, values.run, readFileSync(noteFile, "utf8"));
    noted = true;
    discardInputFile(projectDir, noteFile);
  }
  const { dir, committed } = writeRun(ledgerDir(), projectDir, values.run);
  console.log(committed ? `recorded: ${dir}` : `変化なし（コミットしない）: ${dir}`);
} catch (e) {
  console.error(e.message);
  if (noted) console.error("ノートはランの notes.md に追記済み。二重に追記しないよう、やり直すときは --note-file を付けない");
  process.exit(1);
}
