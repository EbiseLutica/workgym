import { InputError } from "./errors.mjs";
import { PLAN_PERSPECTIVES } from "./plan-review.mjs";
import { SEVERITIES } from "./review.mjs";

/**
 * reviewer の報告（エージェント定義の「出力」の形）を読む。
 * 指摘の行は `<重大度> | <ファイル:行> | <問題> | <修正案>`。問題に | が含まれていてもよい（最初と最後の列以外を問題とみなす）。
 * 返り値: { findings: [{ severity, location, problem, fix }], unread: [パス], ignored: [読み飛ばした行] }
 * 次の報告は例外にする（指摘を黙って落とさないよう、読めない行は拒否する側に倒す）。
 * - 終わりの「以上」の行がない（途中で切れた、エラーで終わった、など）
 * - 指摘の行も「指摘なし」もない、または両方ある
 * - 列が足りない・空の列がある指摘の行
 * - 指摘の行に見えるのに形が崩れている行（重大度で始まるのに | で区切られていない、など）
 */
export function parseReviewerReport(text) {
  const { rows, unread, ignored, none, ended, errors } = scan(text);
  const findings = [];
  for (const { cells, line } of rows) {
    if (!isSeverity(cells[0])) {
      skipOrReject(line, errors, ignored);
      continue;
    }
    if (cells.length < 4 || cells.some((c) => c === "")) {
      errors.push(`列が足りないか空の列がある（重大度 | ファイル:行 | 問題 | 修正案）: ${line}`);
      continue;
    }
    findings.push({
      severity: cells[0].toLowerCase(),
      location: cells[1],
      problem: cells.slice(2, -1).join(" | "),
      fix: cells.at(-1),
    });
  }
  finish({ errors, none, ended, found: findings.length > 0 });
  return { findings, unread, ignored };
}

/**
 * plan-reviewer の報告を読む。
 * 指摘の行は `<重大度> | <観点> | <場所> | <問題> | <修正案>`、uncertain の候補は `uncertain | <タスクID> | <問い>`。
 * 返り値: { findings: [{ perspective, severity, location, problem, fix }], uncertain: [{ task, q }], unread, ignored }
 * 例外にする場合は parseReviewerReport と同じ。観点が決められたもの以外の指摘も例外にする。
 */
export function parsePlanReviewerReport(text) {
  const { rows, unread, ignored, none, ended, errors } = scan(text);
  const findings = [];
  const uncertain = [];
  for (const { cells, line } of rows) {
    if (cells[0].toLowerCase() === "uncertain") {
      if (cells.length < 3 || cells.some((c) => c === "")) errors.push(`列が足りないか空の列がある（uncertain | タスクID | 問い）: ${line}`);
      else uncertain.push({ task: cells[1], q: cells.slice(2).join(" | ") });
      continue;
    }
    if (!isSeverity(cells[0])) {
      skipOrReject(line, errors, ignored);
      continue;
    }
    if (cells.length < 5 || cells.some((c) => c === "")) {
      errors.push(`列が足りないか空の列がある（重大度 | 観点 | 場所 | 問題 | 修正案）: ${line}`);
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
  finish({ errors, none, ended, found: findings.length + uncertain.length > 0 });
  return { findings, uncertain, unread, ignored };
}

export class ReportError extends InputError {}

/**
 * 報告を行に分ける。空行とコードフェンスは捨て、行頭の箇条書きの記号・番号と、表の両端の | は外す。
 * 先頭の列の強調（** や `）も外す。
 * | を含む行は rows に、「未読: 」の行は unread に、「指摘なし」の行は none に、「以上」の行は ended に、
 * それ以外は ignored に入れる。| のない行のうち指摘の行に見えるものは errors に入れる。
 */
function scan(text) {
  const rows = [];
  const unread = [];
  const ignored = [];
  const errors = [];
  let none = false;
  let ended = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim().replace(/^(?:[-*•・]|\d+[.)])\s+/, "");
    if (line === "" || line.startsWith("```")) continue;
    const unreadMatch = line.match(/^未読[:：]\s*(.+)$/);
    if (unreadMatch) {
      const path = unreadMatch[1].trim().replace(/^`(.*)`$/, "$1");
      if (!/^(?:なし|無し|-|—)$/.test(path)) unread.push(path);
      continue;
    }
    if (/^指摘なし。?$/.test(line)) {
      none = true;
      continue;
    }
    if (/^以上。?$/.test(line)) {
      ended = true;
      continue;
    }
    if (!line.includes("|")) {
      ignored.push(line);
      continue;
    }
    const cells = line.replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
    cells[0] = unwrap(cells[0]);
    rows.push({ cells, line });
  }
  const kept = [];
  for (const line of ignored) skipOrReject(line, errors, kept);
  return { rows, unread, ignored: kept, none, ended, errors };
}

/**
 * 指摘の行として読めなかった行のうち、重大度や uncertain で始まるもの（指摘を書こうとして形が崩れた行）は errors に、
 * それ以外（見出し、表の見出しと区切り、前置きの文）は ignored に入れる。
 */
function skipOrReject(line, errors, ignored) {
  const head = line.replace(/^[\s\d.)*_`#>|•・-]+/, "").toLowerCase();
  if ([...SEVERITIES, "uncertain"].some((w) => head.startsWith(w))) {
    errors.push(`指摘の行の形が崩れている（| で区切った形で書き直させる）: ${line}`);
  } else {
    ignored.push(line);
  }
}

function finish({ errors, none, ended, found }) {
  if (none && found) errors.push("「指摘なし」と指摘の行が両方ある");
  if (!none && !found && errors.length === 0) errors.push("指摘の行も「指摘なし」もない（報告が途中で切れているか、形が違う）");
  if (!ended) errors.push("終わりの「以上」の行がない（報告が途中で切れている）");
  if (errors.length > 0) throw new ReportError(errors.join("\n"));
}

const unwrap = (cell) => cell.trim().replace(/^(\*\*|__|`)(.*)\1$/, "$2").trim();
const isSeverity = (cell) => SEVERITIES.includes(cell.toLowerCase());
