// 使い方: node review-packet.mjs --run <run> --task <id> --round <1|2>
// reviewer に読ませる資料（契約・要件・post の結果・差分）を .tasque/tmp/ に書き、そのパスを標準出力に出す。
import { parseArgs } from "node:util";
import { cliProjectDir } from "./lib/git.mjs";
import { writeReviewPacket } from "./lib/review-packet.mjs";
import { REVIEW_ROUNDS } from "./lib/review.mjs";

const usage = "usage: review-packet.mjs --run <run> --task <id> --round <1|2>";

const { values } = parseArgs({
  options: { run: { type: "string" }, task: { type: "string" }, round: { type: "string" } },
});

if (!values.run || !values.task || !REVIEW_ROUNDS.map(String).includes(values.round)) {
  console.error(usage);
  process.exit(2);
}

try {
  console.log(writeReviewPacket(cliProjectDir(), values.run, { task: values.task, round: Number(values.round) }));
} catch (e) {
  console.error(e.message);
  process.exit(2);
}
