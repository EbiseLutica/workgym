// 使い方: node amend-contract.mjs --run <run> --task <id> --kind <delete|edit_denied|edit_test|accept_red> [--path <パス>] [--escalation <番号>]
// エスカレーションへの回答で人間が許した例外を、契約の追補として amendments.json に1件追記する。承認済みの契約は変更しない。
// --escalation は escalations.json の 1 始まりの番号。省略すると、そのタスクの最後の回答済みの項目に紐づける。パスは1ファイルずつ渡す。
// accept_red（pre の Red 確認の不合格を許す）はタスク単位なので --path を渡さない。ほかの種類では --path が要る。
import { parseArgs } from "node:util";
import { PATHLESS_AMENDMENT_KINDS } from "./lib/contract.mjs";
import { cliProjectDir } from "./lib/git.mjs";
import { appendAmendment } from "./lib/run.mjs";

const usage =
  "usage: amend-contract.mjs --run <run> --task <id> --kind <delete|edit_denied|edit_test|accept_red> [--path <パス>] [--escalation <番号>]";

const { values } = parseArgs({
  options: {
    run: { type: "string" },
    task: { type: "string" },
    kind: { type: "string" },
    path: { type: "string" },
    escalation: { type: "string" },
  },
});

const badEscalation = values.escalation !== undefined && !/^[1-9][0-9]*$/.test(values.escalation);
const missingPath = !values.path && !PATHLESS_AMENDMENT_KINDS.includes(values.kind);
if (!values.run || !values.task || !values.kind || missingPath || badEscalation) {
  console.error(usage);
  process.exit(2);
}

try {
  const entry = appendAmendment(cliProjectDir(), values.run, {
    task: values.task,
    kind: values.kind,
    path: values.path,
    escalation: values.escalation === undefined ? undefined : Number(values.escalation),
  });
  console.log(JSON.stringify(entry));
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
