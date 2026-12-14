import { PLAN_PERSPECTIVES } from "./plan-review.mjs";
import { SEVERITIES } from "./review.mjs";

/**
 * reviewer の報告（エージェント定義の「出力」の形）を読む。
 * 指摘の行は `<重大度> | <ファイル:行> | <問題> | <修正案>`。問題に | が含まれていてもよい（最初と最後の列以外を問題とみなす）。
 * 返り値: { findings: [{ severity, location, problem, fix }], unread: [パス], ignored: [読み飛ばした行] }
 * 指摘の行も「指摘なし」もない報告（途中で切れた、エラーで終わった、など）と、形の崩れた指摘の行は例外にする。
 */
export function parseReviewerReport(text) {
  const { rows, unread, ignored, none } = scan(text);
  const findings = [];
  const errors = [];
  for (const { cells, line } of rows) {
    if (!isSeverity(cells[0])) {
      ignored.push(line);
      continue;
    }
    if (cells.length < 4) {
      errors.push(`列が足りない（重大度 | ファイル:行 | 問題 | 修正案）: ${line}`);
      continue;
    }
    findings.push({
      severity: cells[0].toLowerCase(),
      location: cells[1],
      problem: cells.slice(2, -1).join(" | "),
      fix: cells.at(-1),
    });
  }
  finish({ errors, none, found: findings.length > 0 });
  return { findings, unread, ignored };
}

/**
 * plan-reviewer の報告を読む。
 * 指摘の行は `<重大度> | <観点> | <場所> | <問題> | <修正案>`、uncertain の候補は `uncertain | <タスクID> | <問い>`。
 * 返り値: { findings: [{ perspective, severity, location, problem, fix }], uncertain: [{ task, q }], unread, ignored }
 * 例外にする場合は parseReviewerReport と同じ。観点が決められたもの以外の指摘も例外にする。
 */
export function parsePlanReviewerReport(text) {
  const { rows, unread, ignored, none } = scan(text);
  const findings = [];
  const uncertain = [];
  const errors = [];
  for (const { cells, line } of rows) {
    if (cells[0].toLowerCase() === "uncertain") {
      if (cells.length < 3) errors.push(`列が足りない（uncertain | タスクID | 問い）: ${line}`);
      else uncertain.push({ task: cells[1], q: cells.slice(2).join(" | ") });
      continue;
    }
    if (!isSeverity(cells[0])) {
      ignored.push(line);
      continue;
    }
    if (cells.length < 5) {
      errors.push(`列が足りない（重大度 | 観点 | 場所 | 問題 | 修正案）: ${line}`);
      continue;
    }
    if (!PLAN_PERSPECTIVES.includes(cells[1])) {
      errors.push(`観点は ${PLAN_PERSPECTIVES.join("・")} のどれか: ${line}`);
      continue;
    }
    findings.push({
      perspective: cells[1],
      severity: cells[0].toLowerCase(),
      location: cells[2],
      problem: cells.slice(3, -1).join(" | "),
      fix: cells.at(-1),
    });
  }
  finish({ errors, none, found: findings.length + uncertain.length > 0 });
  return { findings, uncertain, unread, ignored };
}

export class ReportError extends Error {}

/**
 * 報告を行に分ける。空行とコードフェンスは捨て、箇条書きの記号と表の両端の | は外す。
 * | を含む行は rows に、「未読: 」の行は unread に、「指摘なし」の行は none に、それ以外は ignored に入れる。
 */
function scan(text) {
  const rows = [];
  const unread = [];
  const ignored = [];
  let none = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim().replace(/^[-*]\s+/, "");
    if (line === "" || line.startsWith("```")) continue;
    const unreadMatch = line.match(/^未読[:：]\s*(.+)$/);
    if (unreadMatch) {
      unread.push(unreadMatch[1].trim().replace(/^`(.*)`$/, "$1"));
      continue;
    }
    if (/^指摘なし。?$/.test(line)) {
      none = true;
      continue;
    }
    if (!line.includes("|")) {
      ignored.push(line);
      continue;
    }
    const cells = line.replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
    rows.push({ cells, line });
  }
  return { rows, unread, ignored, none };
}

function finish({ errors, none, found }) {
  if (none && found) errors.push("「指摘なし」と指摘の行が両方ある");
  if (!none && !found && errors.length === 0) errors.push("指摘の行も「指摘なし」もない（報告が途中で切れているか、形が違う）");
  if (errors.length > 0) throw new ReportError(errors.join("\n"));
}

const isSeverity = (cell) => SEVERITIES.includes(cell.toLowerCase());
