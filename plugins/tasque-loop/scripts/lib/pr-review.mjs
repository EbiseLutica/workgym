import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { inlineCode } from "./markdown.mjs";
import { reviewRounds } from "./review.mjs";
import { loadApproved, runPaths } from "./run.mjs";

/**
 * PR 本文のレビュー欄（Markdown）を、記録済みのレビュー（追記を反映したもの）から作る。
 * 繰越や却下をメインエージェントが書き写して落とさないようにするためのもの。
 * 記録が欠けていれば例外。全タスクに1ラウンド目の記録が要り、修正対象の指摘があるタスクには2ラウンド目の記録も要る。
 * 直近の post が契約の allow の外の変更を記録していれば、タスクごとに一覧で載せる（人間の目に必ず入れるため）。
 * verify pr が記録した allow の外の変更のうち、どのタスクにも出ていないもの（post の後に入った変更など）は別枠で載せる。
 */
export function renderPrReview(projectDir, run) {
  const { tasks } = loadApproved(projectDir, run);
  const missing = [];
  const shown = [];
  const blocks = tasks.map((task) => {
    const rounds = reviewRounds(projectDir, run, task.id);
    const findingsOf = (round) => rounds.find((r) => r.round === round)?.findings;
    const first = findingsOf(1);
    const second = findingsOf(2);
    if (!first) missing.push(`${task.id}: 1ラウンド目のレビューの記録がない`);
    else if (!second && first.some((f) => f.disposition === "fix")) {
      missing.push(`${task.id}: 修正対象の指摘があるのに、2ラウンド目のレビューの記録がない`);
    }

    const all = rounds.flatMap((r) => r.findings);
    const groups = [
      ["修正した指摘", (first ?? []).filter((f) => f.disposition === "fix")],
      ["2ラウンド目に残った指摘", (second ?? []).filter((f) => f.disposition === "fix")],
      ["却下した指摘", all.filter((f) => f.disposition === "rejected")],
      ["繰越（直していない）", all.filter((f) => f.disposition === "carryover")],
    ].filter(([, findings]) => findings.length > 0);

    const outsideAllow = outsideAllowOf(projectDir, run, `${task.id}.post`);
    shown.push(...outsideAllow);
    return [
      `### ${task.id}: ${inline(task.title)}（${rounds.length} ラウンド）`,
      ...(outsideAllow.length > 0 ? [`allow 外の変更:\n\n${pathList(outsideAllow)}`] : []),
      ...(groups.length > 0
        ? groups.map(([name, findings]) => `${name}:\n\n${findings.map(line).join("\n")}`)
        : ["指摘なし。"]),
    ].join("\n\n");
  });
  if (missing.length > 0) throw new Error(missing.join("\n"));

  const unlisted = outsideAllowOf(projectDir, run, "pr").filter((f) => !shown.includes(f));
  if (unlisted.length > 0) {
    blocks.push(`### どのタスクの検査にも出ていない allow 外の変更\n\n${pathList(unlisted)}`);
  }
  return ["## レビュー", ...blocks].join("\n\n") + "\n";
}

/**
 * 検査の結果（.tasque/runs/<run>/tasks/<name>.json）が記録した allow の外の変更。結果がなければ空。
 */
function outsideAllowOf(projectDir, run, name) {
  const file = join(runPaths(projectDir, run).dir, "tasks", `${name}.json`);
  if (!existsSync(file)) return [];
  return JSON.parse(readFileSync(file, "utf8")).diff?.outside_allow ?? [];
}

const pathList = (paths) => paths.map((f) => `- ${inlineCode(f)}`).join("\n");

function line(f) {
  const reason = f.disposition === "rejected" ? `（却下の理由: ${inline(f.reject_reason)}）` : "";
  return `- ${f.severity} ${inline(f.location)}: ${inline(f.problem)}${reason}`;
}

/**
 * 指摘の文章を PR 本文の1行にする。バッククォートの外では、意図しない通知（@名前）、issue へのリンクやクローズ（#番号）、
 * HTML としての解釈（<T> などが消える）が起きないようにする。
 */
function inline(text) {
  return text
    .replace(/\s*\r?\n\s*/g, " ")
    .split(/(`[^`]*`)/)
    .map((part, i) => (i % 2 === 1 ? part : part.replace(/</g, "&lt;").replace(/@(?=\w)|#(?=\d)/g, "$&​")))
    .join("");
}
