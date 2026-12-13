// 使い方: node amend-contract.mjs --run <run> --task <id> --kind <delete|edit_denied|edit_test> --path <パス> [--escalation <番号>]
// エスカレーションへの回答で人間が許した例外を、契約の追補として amendments.json に1件追記する。承認済みの契約は変更しない。
// --escalation は escalations.json の 1 始まりの番号。省略すると、そのタスクの最後の回答済みの項目に紐づける。パスは1ファイルずつ渡す。
import { parseArgs } from "node:util";
import { cliProjectDir } from "./lib/git.mjs";
import { appendAmendment } from "./lib/run.mjs";

const usage =
  "usage: amend-contract.mjs --run <run> --task <id> --kind <delete|edit_denied|edit_test> --path <パス> [--escalation <番号>]";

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
if (!values.run || !values.task || !values.kind || !values.path || badEscalation) {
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
