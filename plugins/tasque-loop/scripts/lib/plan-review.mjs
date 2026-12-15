import { InputError } from "./errors.mjs";
import { writeFileSync } from "node:fs";
import { RUN_ID } from "./contract.mjs";
import { draftPaths, readJson } from "./plan-check.mjs";
import { SEVERITIES } from "./review.mjs";

export const PLAN_PERSPECTIVES = ["要件", "テスト", "分割", "過剰"];

const FINDING_KEYS = ["perspective", "severity", "location", "problem", "fix"];
const UNCERTAIN_KEYS = ["task", "q"];

/**
 * plan-reviewer の結果（{ findings, uncertain }）の形を確かめ、問題の一覧を返す。
 * findings は指摘の配列、uncertain は uncertain の候補（{ task, q }）の配列で、どちらも空でよい。
 * 候補の task は下書きにあるタスク ID に限る。決められた以外のキーと、空の文字列は不正とする。
 */
export function planReviewErrors(result, taskIds) {
  if (typeof result !== "object" || result === null || Array.isArray(result)) {
    return ["結果は { findings, uncertain } のオブジェクトにする"];
  }
  const errors = [];
  for (const key of Object.keys(result)) {
    if (key !== "findings" && key !== "uncertain") errors.push(`キー ${key} は使えない`);
  }
  if (!Array.isArray(result.findings)) errors.push("findings は配列にする");
  if (!Array.isArray(result.uncertain)) errors.push("uncertain は配列にする");
  if (errors.length > 0) return errors;

  result.findings.forEach((f, i) => {
    const where = `指摘 ${i + 1}`;
    if (!isObject(f)) return errors.push(`${where}: オブジェクトにする`);
    unknownKeys(f, FINDING_KEYS, where, errors);
    if (!PLAN_PERSPECTIVES.includes(f.perspective)) errors.push(`${where}: perspective は ${PLAN_PERSPECTIVES.join("|")}`);
    if (!SEVERITIES.includes(f.severity)) errors.push(`${where}: severity は ${SEVERITIES.join("|")}`);
    for (const key of ["location", "problem", "fix"]) {
      if (!isText(f[key])) errors.push(`${where}: ${key} は空でない文字列にする`);
    }
  });
  result.uncertain.forEach((u, i) => {
    const where = `uncertain の候補 ${i + 1}`;
    if (!isObject(u)) return errors.push(`${where}: オブジェクトにする`);
    unknownKeys(u, UNCERTAIN_KEYS, where, errors);
    if (!taskIds.includes(u.task)) errors.push(`${where}: task は下書きのタスク ID（${taskIds.join(", ")}）にする`);
    if (!isText(u.q)) errors.push(`${where}: q は空でない文字列にする`);
  });
  return errors;
}

/**
 * plan-reviewer の結果を .tasque/plan.draft.plan-review.json に書く。承認時に approvePlan がランの plan-review.json に移す。
 * draft_digest には、Red 確認を通った下書きのハッシュ（plan.draft.red.json の digest）を残す。
 * plan-reviewer は Red 確認の後に起動するので、読んだのはこのハッシュの下書き。記録までに下書きが変わっていても取り違えないよう、記録する時点の下書きではなくこちらを使う。
 * 同じ run の記録がすでにあれば書かない（レビューはランの最初の下書きに1回だけ）。別の run の記録が残っていれば上書きする。
 * 形が不正なら何も書かず例外。
 */
export function recordPlanReview(projectDir, result, { now = new Date() } = {}) {
  const paths = draftPaths(projectDir);
  const draft = readJson(paths.draft);
  if (!draft) throw new Error(".tasque/plan.draft.json が読めない");
  if (typeof draft.run !== "string" || !RUN_ID.test(draft.run)) throw new Error(`下書きの run が不正: ${draft.run}`);
  const red = readJson(paths.red);
  if (!red?.digest) throw new Error("Red 確認の結果（.tasque/plan.draft.red.json）がない。Red 確認の後にレビューする");

  const taskIds = Array.isArray(draft.tasks) ? draft.tasks.map((t) => t?.id).filter((id) => typeof id === "string") : [];
  const errors = planReviewErrors(result, taskIds);
  if (errors.length > 0) throw new InputError(errors.join("\n"));

  if (readJson(paths.planReview)?.run === draft.run) throw new InputError(`run ${draft.run} の契約のレビューは記録済み`);

  const entry = {
    run: draft.run,
    recorded_at: now.toISOString(),
    draft_digest: red.digest,
    findings: result.findings,
    uncertain: result.uncertain,
  };
  writeFileSync(paths.planReview, JSON.stringify(entry, null, 2) + "\n");
  return entry;
}

const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const isText = (s) => typeof s === "string" && s.trim() !== "";

function unknownKeys(obj, allowed, where, errors) {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) errors.push(`${where}: キー ${key} は使えない`);
  }
}
