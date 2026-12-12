// 使い方: node allow-oversize.mjs --run <run> --text-file <パス>
// 契約の規模が PR の上限を超えたまま進めてよいという人間の判断を .tasque/plan.draft.oversize.json に書く。
// その run の下書きは、planner の終了時の検査で規模を確かめない。承認（approve.mjs）のときはランの oversize.json に移る。
// 人間の言葉は LLM がシェルに通すと展開されうるので、ファイルで渡す（UTF-8、末尾の改行1つは除く）。
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { cliProjectDir } from "./lib/git.mjs";
import { allowOversize } from "./lib/plan-check.mjs";

const usage = "usage: allow-oversize.mjs --run <run> --text-file <パス>";

const { values } = parseArgs({
  options: {
    run: { type: "string" },
    "text-file": { type: "string" },
  },
});

if (values.run === undefined || values["text-file"] === undefined) {
  console.error(usage);
  process.exit(2);
}

try {
  const text = readFileSync(values["text-file"], "utf8").replace(/\r?\n$/, "");
  const entry = allowOversize(cliProjectDir(), { run: values.run, text });
  console.log(JSON.stringify(entry));
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
