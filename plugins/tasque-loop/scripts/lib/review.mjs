import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { loadApproved, taskFile } from "./run.mjs";

export const REVIEW_ROUNDS = [1, 2];
export const PERSPECTIVES = ["要件", "正確性", "整合"];
export const SEVERITIES = ["blocker", "major", "minor", "nit"];
export const DISPOSITIONS = ["fix", "rejected", "carryover"];

const FINDING_KEYS = ["perspective", "severity", "location", "problem", "fix", "disposition", "reject_reason"];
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
  if (existsSync(file)) throw new Error(`タスク ${task} のラウンド ${round} のレビューは記録済み`);
  if (round === 2 && !existsSync(taskFile(projectDir, run, task, ".review-1.json"))) {
    throw new Error(`タスク ${task} のラウンド 1 の記録がない`);
  }

  const entry = { run, task, round, recorded_at: now.toISOString(), findings };
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(entry, null, 2) + "\n", { flag: "wx" });
  return entry;
}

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
