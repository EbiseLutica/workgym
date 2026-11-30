import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { matchesAny } from "./contract.mjs";
import { loadConfig } from "./config.mjs";
import { git } from "./git.mjs";
import { REVIEW_ROUNDS, reviewRounds } from "./review.mjs";
import { loadApproved, runPaths, taskFile } from "./run.mjs";

/**
 * reviewer に読ませる資料（要件の原文、タスク契約、エスカレーションへの回答、post の結果、差分）を
 * .tasque/tmp/review-<タスク>-<ラウンド>.md に書き、そのパスを返す。ラウンド2には1ラウンド目の修正対象の指摘も含める。
 * メインエージェントが差分をプロンプトに書き写さずに済むようにするためのもの。
 * 直近の post が通っていなければ例外。差分は post の結果の基点と変更の一覧から作り、新規ファイルは中身を載せる。
 * 契約どおりに消したファイルと diff_exclude に一致するファイルは、名前だけを載せる。
 */
export function writeReviewPacket(projectDir, run, { task: taskId, round }) {
  if (!REVIEW_ROUNDS.includes(round)) throw new Error(`round が不正: ${round}`);
  const plan = loadApproved(projectDir, run);
  const task = plan.tasks.find((t) => t.id === taskId);
  if (!task) throw new Error(`run ${run} にタスク ${taskId} はない`);

  const post = readRequired(taskFile(projectDir, run, taskId, ".post.json"), `${taskId} の post の結果がない`);
  if (!post.ok) throw new Error(`${taskId} の直近の post が通っていない`);

  const sections = [
    `# レビュー資料（run ${run} / ${taskId} / ラウンド ${round}）`,
    section("要件の原文", fenced(plan.request)),
    section("タスク契約", fenced(JSON.stringify(task, null, 2), "json")),
  ];

  const { escalations: file } = runPaths(projectDir, run);
  const answered = (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : []).filter(
    (e) => e.task === taskId && "answer" in e,
  );
  if (answered.length > 0) {
    sections.push(section("エスカレーションと人間の回答", fenced(JSON.stringify(answered.map(({ q, answer }) => ({ q, answer })), null, 2), "json")));
  }

  if (round === 2) {
    const first = reviewRounds(projectDir, run, taskId).find((r) => r.round === 1);
    if (!first) throw new Error(`${taskId} のラウンド 1 の記録がない`);
    const targets = first.findings.filter((f) => f.disposition === "fix");
    sections.push(section("1ラウンド目の修正対象の指摘", fenced(JSON.stringify(targets, null, 2), "json")));
  }

  sections.push(
    section("post の結果", post.checks.map((c) => `- ${c.ok ? "ok" : "NG"}: ${c.name}${c.detail ? `（${c.detail}）` : ""}`).join("\n")),
    ...diffSections(projectDir, post.diff),
  );

  const out = join(projectDir, ".tasque", "tmp", `review-${taskId}-${round}.md`);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, sections.join("\n\n") + "\n");
  return out;
}

function diffSections(projectDir, { base, changed, deleted }) {
  const exclude = loadConfig(projectDir).diff_exclude;
  const listed = changed.filter((f) => !deleted.includes(f));
  const omitted = listed.filter((f) => matchesAny(f, exclude));
  const shown = listed.filter((f) => !omitted.includes(f));

  const untrackedSet = new Set(git(projectDir, ["ls-files", "--others", "--exclude-standard", "-z"]).split("\0"));
  const untracked = shown.filter((f) => untrackedSet.has(f));
  const tracked = shown.filter((f) => !untrackedSet.has(f));

  // パスを指定しない git diff はすべての変更を出すので、対象がないときは呼ばない
  const diff = tracked.length
    ? git(projectDir, ["--literal-pathspecs", "diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--no-color", base, "--", ...tracked])
    : "";

  const sections = [section(`差分（基点 ${base}）`, diff ? fenced(diff, "diff") : "追跡済みのファイルの差分はない。")];
  for (const f of untracked) sections.push(section(`新規ファイル: ${f}`, newFileBody(join(projectDir, f))));
  if (deleted.length > 0) sections.push(section("契約どおりに削除したファイル", bullets(deleted)));
  if (omitted.length > 0) sections.push(section("中身を省いたファイル（diff_exclude）", bullets(omitted)));
  return sections;
}

/**
 * 新規ファイルの中身。シンボリックリンクは、プロジェクトの外の内容を写さないように、たどらずリンク先の名前だけを示す。
 */
function newFileBody(file) {
  if (!existsSync(file)) return "（ファイルがない）";
  if (lstatSync(file).isSymbolicLink()) return `シンボリックリンク → ${readlinkSync(file)}`;
  const body = readFileSync(file);
  return body.includes(0) ? `（バイナリ、${body.length} バイト）` : fenced(body.toString("utf8"));
}

/**
 * 中身に含まれるどのバッククォートの連続よりも長いフェンスで囲む。
 */
function fenced(text, lang = "") {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((m) => m.length));
  const fence = "`".repeat(longest + 1);
  return `${fence}${lang}\n${text.replace(/\n$/, "")}\n${fence}`;
}

const section = (title, body) => `## ${title}\n\n${body}`;
const bullets = (items) => items.map((i) => `- ${i}`).join("\n");

function readRequired(file, message) {
  if (!existsSync(file)) throw new Error(message);
  return JSON.parse(readFileSync(file, "utf8"));
}
