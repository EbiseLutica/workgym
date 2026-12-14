import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { matchesAny } from "./contract.mjs";
import { inlineCode } from "./markdown.mjs";
import { loadConfig } from "./config.mjs";
import { git } from "./git.mjs";
import { REVIEW_ROUNDS, reviewRounds } from "./review.mjs";
import { loadAmendments, loadApproved, runPaths, taskFile } from "./run.mjs";

const AMENDMENT_LABELS = {
  delete: "削除",
  edit_denied: "deny のファイルの編集",
  edit_test: "受け入れテストの編集",
  accept_red: "実装前に受け入れコマンドが落ちないまま進める（Red 確認の不合格を許す）",
};

/**
 * reviewer に読ませる資料を .tasque/tmp/review-<タスク>-<ラウンド>.md に書き、そのパスを返す。
 * 資料本体には要件の原文、タスク契約、エスカレーションへの回答、post の結果、変更したファイルの一覧を載せ、
 * ラウンド2には1ラウンド目の修正対象の指摘も含める。
 * 差分やファイルの中身は本体に写さない。大きな変更で資料が読み切れなくなるのを避けるため。
 * 既存のファイルの差分はファイルごとに .tasque/tmp/review-<タスク>-<ラウンド>/<連番>.diff に書き、一覧にはそのパスと行数を載せる。
 * reviewer は Bash を使えず git diff を取れないので、差分はここで作っておく。新規ファイルはワークツリーのパスと行数だけを載せる。
 * 契約どおりに消したファイルと diff_exclude に一致するファイルは名前だけを、allow の外の変更には印を付けて載せる。
 * 直近の post が通っていなければ例外。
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

  const amendments = loadAmendments(projectDir, run).filter((a) => a.task === taskId);
  if (amendments.length > 0) {
    const lines = amendments.map(
      (a) => `- ${AMENDMENT_LABELS[a.kind]}${a.path ? `: ${inlineCode(a.path)}` : ""}（エスカレーション ${a.escalation} の回答）`,
    );
    sections.push(
      section(
        "人間が許した例外（契約の追補）",
        ["承認後に、エスカレーションへの回答で人間が許した。これらのパスに限って、契約の制限の外の変更は誤りではない。", ...lines].join("\n"),
      ),
    );
  }

  if (round === 2) {
    const first = reviewRounds(projectDir, run, taskId).find((r) => r.round === 1);
    if (!first) throw new Error(`${taskId} のラウンド 1 の記録がない`);
    const targets = first.findings.filter((f) => f.disposition === "fix");
    sections.push(section("1ラウンド目の修正対象の指摘", fenced(JSON.stringify(targets, null, 2), "json")));
  }

  const name = `review-${taskId}-${round}`;
  const tmp = join(projectDir, ".tasque", "tmp");
  sections.push(
    section("post の結果", post.checks.map((c) => `- ${c.ok ? "ok" : "NG"}: ${c.name}${c.detail ? `（${c.detail}）` : ""}`).join("\n")),
    ...fileSections(projectDir, post.diff, { diffDir: join(tmp, name), diffDirRel: `.tasque/tmp/${name}` }),
  );

  const out = join(tmp, `${name}.md`);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, sections.join("\n\n") + "\n");
  return out;
}

/**
 * 変更したファイルの一覧の節。既存のファイルの差分は diffDir に1ファイルずつ書く（前回の資料の差分は消してから書く）。
 */
function fileSections(projectDir, { base, changed, deleted, outside_allow: outsideAllow = [] }, { diffDir, diffDirRel }) {
  const exclude = loadConfig(projectDir).diff_exclude;
  const listed = changed.filter((f) => !deleted.includes(f));
  const omitted = listed.filter((f) => matchesAny(f, exclude));
  const shown = listed.filter((f) => !omitted.includes(f));

  const untrackedSet = new Set(git(projectDir, ["ls-files", "--others", "--exclude-standard", "-z"]).split("\0"));
  const untracked = shown.filter((f) => untrackedSet.has(f));
  const tracked = shown.filter((f) => !untrackedSet.has(f));
  const mark = (f) => (outsideAllow.includes(f) ? " **［allow 外］**" : "");

  // ファイル名は連番にする。変更したパスをそのまま使うと、別の変更のディレクトリ名や大文字小文字違いの名前とぶつかりうるため
  rmSync(diffDir, { recursive: true, force: true });
  mkdirSync(diffDir, { recursive: true });
  const modifiedLines = tracked.map((f, i) => {
    const diff = git(projectDir, ["--literal-pathspecs", "diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--no-color", base, "--", f]);
    const name = `${String(i + 1).padStart(3, "0")}.diff`;
    writeFileSync(join(diffDir, name), diff);
    return `- ${inlineCode(f)}${mark(f)} — 差分: ${inlineCode(`${diffDirRel}/${name}`)}（${lineCount(diff)} 行）`;
  });
  const newLines = untracked.map((f) => `- ${inlineCode(f)}${mark(f)} — ${newFileNote(join(projectDir, f))}`);

  const sections = [
    section(
      `変更したファイル（基点 ${base}）`,
      [
        "差分とファイルの中身は資料に写していない。「既存のファイルの変更」の差分ファイルと、「新規ファイル」のファイル（バイナリとシンボリックリンクを除く）は、すべて Read で最後まで読む。",
        outsideAllow.length > 0
          ? "［allow 外］の印は契約の allow に一致しない変更。goal を満たすのに必要だったかを、整合の観点で必ず判断する。"
          : "",
      ]
        .filter(Boolean)
        .join("\n"),
    ),
    section("既存のファイルの変更", modifiedLines.length ? modifiedLines.join("\n") : "ない。"),
    section("新規ファイル（ワークツリーのパス）", newLines.length ? newLines.join("\n") : "ない。"),
  ];
  if (deleted.length > 0) sections.push(section("契約（と追補）どおりに削除したファイル（読まなくてよい）", bullets(deleted)));
  if (omitted.length > 0) {
    sections.push(section("中身を省いたファイル（diff_exclude。読まなくてよい）", omitted.map((f) => `- ${inlineCode(f)}${mark(f)}`).join("\n")));
  }
  return sections;
}

/**
 * 新規ファイルの行数などの注記。シンボリックリンクは、プロジェクトの外の内容を読ませないように、たどらずリンク先の名前だけを示す。
 */
function newFileNote(file) {
  if (!existsSync(file)) return "（ファイルがない）";
  if (lstatSync(file).isSymbolicLink()) return `シンボリックリンク → ${readlinkSync(file)}（たどらない）`;
  const body = readFileSync(file);
  return body.includes(0) ? `バイナリ、${body.length} バイト` : `${lineCount(body.toString("utf8"))} 行`;
}

function lineCount(text) {
  if (text === "") return 0;
  return text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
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
