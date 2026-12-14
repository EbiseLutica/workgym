import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { InputError } from "./errors.mjs";
import { parseReviewerReport, ReportError } from "./report.mjs";
import { loadApproved, taskFile } from "./run.mjs";

export const REVIEW_ROUNDS = [1, 2];
export const PERSPECTIVES = ["要件", "正確性", "整合"];
export const SEVERITIES = ["blocker", "major", "minor", "nit"];
export const DISPOSITIONS = ["fix", "rejected", "carryover"];

const FINDING_KEYS = ["perspective", "severity", "location", "problem", "fix", "disposition", "reject_reason", "duplicates"];
const DUPLICATE_KEYS = ["perspective", "severity", "location", "problem", "fix"];
const TEXT_KEYS = ["location", "problem", "fix"];

/**
 * 指摘の配列の形を確かめ、問題の一覧を返す。空の配列は指摘なしとして正しい。
 * 決められた以外のキーと、空の文字列は不正とする。
 */
export function findingErrors(findings) {
  if (!Array.isArray(findings)) return ["指摘は配列にする"];
  const errors = [];
  findings.forEach((f, i) => {
    const where = `指摘 ${i + 1}`;
    if (typeof f !== "object" || f === null || Array.isArray(f)) {
      errors.push(`${where}: オブジェクトにする`);
      return;
    }
    for (const key of Object.keys(f)) {
      if (!FINDING_KEYS.includes(key)) errors.push(`${where}: キー ${key} は使えない`);
    }
    if (!PERSPECTIVES.includes(f.perspective)) errors.push(`${where}: perspective は ${PERSPECTIVES.join("|")}`);
    if (!SEVERITIES.includes(f.severity)) errors.push(`${where}: severity は ${SEVERITIES.join("|")}`);
    if (!DISPOSITIONS.includes(f.disposition)) errors.push(`${where}: disposition は ${DISPOSITIONS.join("|")}`);
    for (const key of TEXT_KEYS) {
      if (!isText(f[key])) errors.push(`${where}: ${key} は空でない文字列にする`);
    }
    if (f.reject_reason !== undefined && !isText(f.reject_reason)) {
      errors.push(`${where}: reject_reason は空でない文字列にする`);
    }
    if (f.disposition === "rejected" && f.reject_reason === undefined) {
      errors.push(`${where}: disposition が rejected なら reject_reason が必要`);
    }
    if (f.duplicates !== undefined) {
      const ok =
        Array.isArray(f.duplicates) &&
        f.duplicates.every(
          (d) =>
            typeof d === "object" &&
            d !== null &&
            Object.keys(d).every((k) => DUPLICATE_KEYS.includes(k)) &&
            PERSPECTIVES.includes(d.perspective) &&
            SEVERITIES.includes(d.severity) &&
            TEXT_KEYS.every((k) => isText(d[k])),
        );
      if (!ok) errors.push(`${where}: duplicates は、まとめた指摘（${DUPLICATE_KEYS.join("・")}）の配列にする`);
    }
  });
  return errors;
}

const isText = (s) => typeof s === "string" && s.trim() !== "";

/**
 * タスクのレビュー結果（指摘の配列）を tasks/<id>.review-<round>.json に1回分書く。
 * 承認済みのランと契約にあるタスクだけを受け付ける。ラウンド2は、ラウンド1の記録があるときだけ書く。
 * 同じラウンドの記録がすでにあれば書かない。形が不正なら何も書かず例外。
 */
export function recordReview(projectDir, run, { task, round, findings }, { now = new Date() } = {}) {
  if (!REVIEW_ROUNDS.includes(round)) throw new Error(`round が不正: ${round}`);
  const plan = loadApproved(projectDir, run);
  if (!plan.tasks.some((t) => t.id === task)) throw new Error(`run ${run} にタスク ${task} はない`);
  const errors = findingErrors(findings);
  if (errors.length > 0) throw new Error(errors.join("\n"));

  const file = taskFile(projectDir, run, task, `.review-${round}.json`);
  if (existsSync(file)) throw new InputError(`タスク ${task} のラウンド ${round} のレビューは記録済み`);
  if (round === 2 && !existsSync(taskFile(projectDir, run, task, ".review-1.json"))) {
    throw new Error(`タスク ${task} のラウンド 1 の記録がない`);
  }

  const entry = { run, task, round, recorded_at: now.toISOString(), findings };
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(entry, null, 2) + "\n", { flag: "wx" });
  return entry;
}

/**
 * 1ラウンド分の reviewer の報告（観点ごとの文章）を読み、通し番号を付けた指摘の一覧にして
 * .tasque/tmp/review-<id>-<round>.collected.json に書く。record-review がこれと扱いの決定から記録を作る。
 * 3つの観点の報告が揃っていない、どれかの報告が形を満たさない、または「未読:」の行があれば、何も書かず例外。
 * 例外のメッセージには、やり直させる観点を書く。
 */
export function collectReview(projectDir, run, { task, round, reports }) {
  if (!REVIEW_ROUNDS.includes(round)) throw new Error(`round が不正: ${round}`);
  const plan = loadApproved(projectDir, run);
  if (!plan.tasks.some((t) => t.id === task)) throw new Error(`run ${run} にタスク ${task} はない`);
  const unknown = Object.keys(reports).filter((p) => !PERSPECTIVES.includes(p));
  if (unknown.length > 0) throw new InputError(`観点は ${PERSPECTIVES.join("・")}: ${unknown.join(", ")}`);
  const missing = PERSPECTIVES.filter((p) => !(p in reports));
  if (missing.length > 0) throw new InputError(`報告が揃っていない: ${missing.join("・")}`);
  const file = collectedFile(projectDir, task, round);
  rmSync(file, { force: true });

  const findings = [];
  const ignored = [];
  const errors = [];
  for (const perspective of PERSPECTIVES) {
    try {
      const r = parseReviewerReport(reports[perspective]);
      if (r.unread.length > 0) {
        errors.push(`${perspective}: 読み切れなかったファイルがある。読ませ直す: ${r.unread.join(", ")}`);
        continue;
      }
      for (const f of r.findings) findings.push({ no: findings.length + 1, perspective, ...f });
      ignored.push(...r.ignored.map((line) => `${perspective}: ${line}`));
    } catch (e) {
      if (!(e instanceof ReportError)) throw e;
      errors.push(`${perspective}: 報告の形を満たさない。やり直させる: ${e.message.replaceAll("\n", " / ")}`);
    }
  }
  if (errors.length > 0) throw new ReportError(errors.join("\n"));

  const collected = { run, task, round, findings };
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(collected, null, 2) + "\n");
  return { ...collected, ignored };
}

/**
 * collectReview が書いた一覧のパス。
 */
export function collectedFile(projectDir, task, round) {
  return join(projectDir, ".tasque", "tmp", `review-${task}-${round}.collected.json`);
}

const DECISION_KEYS = ["reject", "duplicate"];

/**
 * 集めた指摘に扱いを付けて、recordReview に渡す指摘の配列にする。
 * decisions は { reject: [{ no, reason }], duplicate: [{ no, of }] }（どちらも省略可）。
 * - reject の指摘は rejected にし、reason を reject_reason にする
 * - duplicate の指摘は、同じ問題を指す of の指摘にまとめる。まとめた指摘は、まとめ先の duplicates に残す
 * - それ以外は、blocker・major を fix、minor・nit を carryover にする
 * 決定の誤りは InputError。番号の誤り（ない番号、同じ番号を2回、まとめた先もまとめられる側）のほか、
 * 重い指摘を軽い指摘にまとめること（重大度を理由なく下げられるため）と、「テスト未カバー: 」の指摘と
 * そうでない指摘をまとめること（直しても再発を検出するテストは増えないため）も誤りとする。
 */
export function decideFindings(collected, decisions = {}) {
  const errors = [];
  if (typeof decisions !== "object" || decisions === null || Array.isArray(decisions)) {
    throw new InputError("扱いの決定は { reject, duplicate } のオブジェクトにする");
  }
  for (const key of Object.keys(decisions)) {
    if (!DECISION_KEYS.includes(key)) errors.push(`キー ${key} は使えない`);
  }
  const reject = decisions.reject ?? [];
  const duplicate = decisions.duplicate ?? [];
  if (!Array.isArray(reject)) errors.push("reject は配列にする");
  if (!Array.isArray(duplicate)) errors.push("duplicate は配列にする");
  if (errors.length > 0) throw new InputError(errors.join("\n"));

  const byNo = new Map(collected.findings.map((f) => [f.no, f]));
  const seen = new Set();
  const useNo = (no, where) => {
    if (!byNo.has(no)) errors.push(`${where}: no ${no} の指摘はない（1〜${byNo.size}）`);
    else if (seen.has(no)) errors.push(`${where}: no ${no} を2回使っている`);
    seen.add(no);
  };
  const reasons = new Map();
  reject.forEach((d, i) => {
    useNo(d?.no, `reject ${i + 1}`);
    if (!isText(d?.reason)) errors.push(`reject ${i + 1}: reason は空でない文字列にする`);
    reasons.set(d?.no, d?.reason);
  });
  const merged = new Map();
  duplicate.forEach((d, i) => {
    const where = `duplicate ${i + 1}`;
    useNo(d?.no, where);
    if (!byNo.has(d?.of) || d?.of === d?.no) {
      errors.push(`${where}: of は別の指摘の no にする`);
      return;
    }
    merged.set(d.no, d.of);
    const from = byNo.get(d.no);
    const to = byNo.get(d.of);
    if (!from) return;
    if (SEVERITIES.indexOf(to.severity) > SEVERITIES.indexOf(from.severity)) {
      errors.push(`${where}: ${from.severity} の no ${d.no} を、より軽い ${to.severity} の no ${d.of} にはまとめられない（重いほうを残す）`);
    }
    if (isUncovered(from) !== isUncovered(to)) {
      errors.push(`${where}: 「テスト未カバー: 」の指摘は、そうでない指摘とまとめない`);
    }
  });
  duplicate.forEach((d, i) => {
    if (merged.has(d?.of)) errors.push(`duplicate ${i + 1}: まとめ先の no ${d.of} も duplicate に挙がっている`);
  });
  if (errors.length > 0) throw new InputError(errors.join("\n"));

  return collected.findings
    .filter((f) => !merged.has(f.no))
    .map(({ no, ...f }) => {
      const dups = [...merged].filter(([, of]) => of === no).map(([n]) => {
        const { no: _, ...d } = byNo.get(n);
        return d;
      });
      const decided = reasons.has(no)
        ? { ...f, disposition: "rejected", reject_reason: reasons.get(no) }
        : { ...f, disposition: f.severity === "blocker" || f.severity === "major" ? "fix" : "carryover" };
      return dups.length > 0 ? { ...decided, duplicates: dups } : decided;
    });
}

const isUncovered = (f) => f.problem.startsWith("テスト未カバー");

/**
 * 記録済みのレビューへの追記を tasks/<id>.review-amendments.json に足す。元の記録は書き換えない。
 * 追記は次の2種類の配列で渡す。
 * - 却下: { round, index, reject_reason }。index はそのラウンドの指摘（追記を反映した一覧）の 1 始まりの番号
 * - 追加: { round, finding }。finding は指摘1件で、disposition は rejected か carryover（直す指摘は後から足せない）
 * どれか1件でも不正なら何も書かず例外。
 */
export function amendReview(projectDir, run, { task, amendments }, { now = new Date() } = {}) {
  const plan = loadApproved(projectDir, run);
  if (!plan.tasks.some((t) => t.id === task)) throw new Error(`run ${run} にタスク ${task} はない`);
  if (!Array.isArray(amendments) || amendments.length === 0) throw new Error("追記は空でない配列にする");

  const rounds = reviewRounds(projectDir, run, task);
  const entries = amendments.map((a, i) => {
    const fail = (message) => {
      throw new Error(`追記 ${i + 1}: ${message}`);
    };
    const target = rounds.find((r) => r.round === a?.round) ?? fail(`ラウンド ${a?.round} の記録がない`);
    if ("finding" in a) {
      const errors = findingErrors([a.finding]);
      if (errors.length > 0) fail(errors.join("。"));
      if (a.finding.disposition === "fix") fail("追加する指摘の disposition は rejected か carryover にする");
      // 同じ呼び出しの後ろの追記が、ここで足した指摘を番号で指せるようにする
      target.findings.push(a.finding);
      return { round: a.round, finding: a.finding };
    }
    if (!Number.isInteger(a.index) || a.index < 1 || a.index > target.findings.length) {
      fail(`index は 1〜${target.findings.length} の整数にする`);
    }
    if (!isText(a.reject_reason)) fail("reject_reason は空でない文字列にする");
    return { round: a.round, index: a.index, reject_reason: a.reject_reason };
  });

  const file = amendmentsFile(projectDir, run, task);
  const list = [...readList(file), ...entries.map((e) => ({ recorded_at: now.toISOString(), ...e }))];
  writeFileSync(file, JSON.stringify(list, null, 2) + "\n");
  return entries;
}

/**
 * タスクのレビューを、追記を反映した { round, findings } の配列（ラウンド順、記録のあるラウンドだけ）で返す。
 */
export function reviewRounds(projectDir, run, task) {
  const rounds = REVIEW_ROUNDS.flatMap((round) => {
    const file = taskFile(projectDir, run, task, `.review-${round}.json`);
    return existsSync(file) ? [{ round, findings: JSON.parse(readFileSync(file, "utf8")).findings }] : [];
  });
  for (const a of readList(amendmentsFile(projectDir, run, task))) {
    const { findings } = rounds.find((r) => r.round === a.round);
    if ("finding" in a) findings.push(a.finding);
    else findings[a.index - 1] = { ...findings[a.index - 1], disposition: "rejected", reject_reason: a.reject_reason };
  }
  return rounds;
}

const amendmentsFile = (projectDir, run, task) => taskFile(projectDir, run, task, ".review-amendments.json");

const readList = (file) => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : []);
