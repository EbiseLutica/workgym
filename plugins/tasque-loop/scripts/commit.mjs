// 使い方:
//   node commit.mjs --run <run> --tests --prefix <接頭辞> [--trailer <行>]...           承認後、受け入れテストをコミットする
//   node commit.mjs --run <run> --task <id> --prefix <接頭辞> [--trailer <行>]...       post を通ったタスクを1コミットにする
// 接頭辞はリポジトリのコミットの書き方に合わせる（例: test:、feat(scope):）。件名は接頭辞にラン名かタスクの title を続けたもの。
// --subject で件名全体を指定できる（リポジトリのコミットが日本語でないときなど）。そのときは --prefix を省ける。
// --trailer はセッションの帰属表記など、最後の段落に入れる行（繰り返せる）。
// コミットしたら台帳にも記録する。台帳の失敗では終了コードを変えず、結果の ledger と標準エラーに出す。
// 結果を JSON で標準出力に出して exit 0。post がない・通っていない・post の後に作業ツリーが変わったときは exit 1（post を通し直す）。
// 余計なパスがステージにある・承認後にテストが変わったなどの異常は exit 2。
import { parseArgs } from "node:util";
import { commitRun } from "./lib/commit.mjs";
import { exitWith } from "./lib/errors.mjs";
import { cliProjectDir } from "./lib/git.mjs";
import { recordLedger } from "./lib/ledger.mjs";

const usage = "usage: commit.mjs --run <run> (--tests | --task <id>) (--prefix <接頭辞> | --subject <件名>) [--trailer <行>]...";

let values;
try {
  ({ values } = parseArgs({
    options: {
      run: { type: "string" },
      task: { type: "string" },
      tests: { type: "boolean" },
      prefix: { type: "string" },
      subject: { type: "string" },
      trailer: { type: "string", multiple: true },
    },
  }));
} catch {
  console.error(usage);
  process.exit(2);
}
if (!values.run || !(values.prefix || values.subject) || Boolean(values.tests) === Boolean(values.task)) {
  console.error(usage);
  process.exit(2);
}

try {
  const projectDir = cliProjectDir();
  const result = commitRun(projectDir, values.run, {
    task: values.task,
    tests: values.tests,
    prefix: values.prefix,
    subject: values.subject,
    trailers: values.trailer ?? [],
  });
  result.ledger = recordLedger(projectDir, values.run);
  if (!result.ledger.ok) console.error(`⚠ 台帳に記録できなかった（完了報告に含める）: ${result.ledger.error}`);
  console.log(JSON.stringify(result, null, 2));
} catch (e) {
  exitWith(e);
}
