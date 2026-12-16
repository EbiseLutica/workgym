import { createHash } from "node:crypto";
import { appendFileSync, chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  AMENDMENT_KINDS,
  PATHLESS_AMENDMENT_KINDS,
  RUN_ID,
  TASK_ID,
  declaredDeletes,
  guardedKind,
  isDenied,
  testOwner,
  validatePlan,
} from "./contract.mjs";
import { currentBranch, git, isTrackedAs } from "./git.mjs";
import { canonicalPathError, isSamePath } from "./paths.mjs";
import { draftDigest, draftPaths, planDigest, readJson } from "./plan-check.mjs";

export const REVIEW_VERDICTS = ["changes_requested", "approved"];

/**
 * ランのファイル配置。
 * - approved.json: 承認時に凍結した契約。以後は書き換えない
 * - approval.json: 凍結した契約の sha256、承認日時、基点コミット、テストファイルの sha256
 * - baseline.json: 承認時に .tasque/baseline.json から写した基点の記録
 * - escalations.json: 実行中に implementer が上げた不確実な点と、それへの人間の回答（項目の追記と、未回答の項目への回答の記録だけ）
 * - amendments.json: エスカレーションへの回答で人間が許した例外（契約の追補）。追記だけ
 * - reviews.json: 承認時に下書きから移した、人間のレビュー結果の記録
 * - plan-review.json: 承認時に下書きから移した、plan-reviewer のレビュー結果の記録
 * - notes.md: ランを回して気づいた tasque の課題の自由記述。追記だけ
 * - tests/: 承認時に作業ツリーから退避した受け入れテスト（プロジェクト相対のパスのまま置く）。各タスクの pre の前に戻してコミットする
 */
export function runPaths(projectDir, run) {
  if (!RUN_ID.test(run)) throw new Error(`run id が不正: ${run}`);
  const dir = join(projectDir, ".tasque", "runs", run);
  return {
    dir,
    approved: join(dir, "approved.json"),
    approval: join(dir, "approval.json"),
    baseline: join(dir, "baseline.json"),
    escalations: join(dir, "escalations.json"),
    amendments: join(dir, "amendments.json"),
    reviews: join(dir, "reviews.json"),
    planReview: join(dir, "plan-review.json"),
    notes: join(dir, "notes.md"),
    tests: join(dir, "tests"),
  };
}

/**
 * タスク単位のファイルの置き場所。ID をファイル名に使うので形式を確かめる。
 */
export function taskFile(projectDir, run, taskId, suffix) {
  if (typeof taskId !== "string" || !TASK_ID.test(taskId)) throw new Error(`task id が不正: ${taskId}`);
  return join(runPaths(projectDir, run).dir, "tasks", `${taskId}${suffix}`);
}

/**
 * worktree を作った直後（planner より前）に記録する基点。verify --phase baseline が書く。
 */
export function baselinePath(projectDir) {
  return join(projectDir, ".tasque", "baseline.json");
}

/**
 * 契約を ready として検証し、承認済みとして凍結する。凍結済みのランは上書きしない。
 * 次のいずれかなら承認しない。
 * - .tasque/baseline.json がない、または基点の全体テストが落ちていた
 * - HEAD が detached か、現在のブランチが契約の base と同じ（ベースブランチで直接作業させない）
 * - tests に挙げたファイルがない
 * 承認記録には基点コミット（base_commit）と、全タスクのテストファイルの sha256 を残す。
 * 承認したら、全タスクのテストを退避して作業ツリーから外す（stashTests）。コミットはしない。
 * 下書きのレビュー結果があれば、承認に成功したあとでランの reviews.json に移す。
 * 同じ run の plan-reviewer の記録があれば、ランの plan-review.json に移す（別の run の記録は残す）。
 * 戻り値は凍結した契約のパスとハッシュ。
 */
export function approvePlan(projectDir, plan, { now = new Date() } = {}) {
  const errors = validatePlan(plan, { stage: "ready" });
  if (errors.length > 0) throw new ContractError(errors);

  const paths = runPaths(projectDir, plan.run);
  if (existsSync(paths.approved)) {
    throw new Error(`run ${plan.run} は承認済み。変更は新しい run で行う`);
  }

  const baseline = readJson(baselinePath(projectDir));
  if (!baseline?.commit) {
    throw new Error(".tasque/baseline.json がない。worktree を作った直後に verify --phase baseline を走らせる");
  }
  if (baseline.ok === false) throw new Error("基点で全体テストが落ちている。ランを始める前に直す");

  const branch = currentBranch(projectDir);
  if (branch === null) throw new Error("HEAD が detached。作業ブランチに切り替えてから承認する");
  if (branch === plan.base) throw new Error(`現在のブランチが base（${plan.base}）と同じ。作業ブランチで承認する`);

  const tests = {};
  for (const t of plan.tasks.flatMap((task) => task.tests).sort()) {
    const file = join(projectDir, t);
    if (!existsSync(file)) throw new Error(`テスト ${t} がない`);
    tests[t] = sha256Of(readFileSync(file));
  }

  mkdirSync(paths.dir, { recursive: true });
  const body = JSON.stringify(plan, null, 2) + "\n";
  const sha256 = sha256Of(body);
  writeFileSync(paths.approved, body, { flag: "wx" });
  chmodSync(paths.approved, 0o444);
  writeFileSync(paths.baseline, JSON.stringify(baseline, null, 2) + "\n", { flag: "wx" });
  writeFileSync(
    paths.approval,
    JSON.stringify(
      { run: plan.run, sha256, approved_at: now.toISOString(), base_commit: baseline.commit, branch, tests },
      null,
      2,
    ) + "\n",
    { flag: "wx" },
  );
  const draft = draftPaths(projectDir);
  if (existsSync(draft.reviews)) renameSync(draft.reviews, paths.reviews);
  if (readJson(draft.planReview)?.run === plan.run) renameSync(draft.planReview, paths.planReview);
  stashTests(projectDir, plan.run, Object.keys(tests));
  return { path: paths.approved, sha256 };
}

/**
 * 承認したテストをランの tests/ に写し、作業ツリーから外す。
 * テストを一度にコミットすると、テストプロジェクトをまとめてビルドする言語では、後のタスクのテストが参照する
 * 未実装の型のせいで前のタスクの受け入れコマンドが落ちる。そのため各タスクのテストは、そのタスクの pre の直前に戻す（restoreTests）。
 * 追跡済みのファイル（planner が既存のテストに書き足したもの）は HEAD の中身に戻し、未追跡のファイルは消す。
 * 途中で止まっても戻せるよう、全部写してから外す。
 */
function stashTests(projectDir, run, tests) {
  const dir = runPaths(projectDir, run).tests;
  for (const t of tests) {
    mkdirSync(dirname(join(dir, t)), { recursive: true });
    copyFileSync(join(projectDir, t), join(dir, t));
  }
  for (const t of tests) {
    if (isTrackedAs(projectDir, t)) git(projectDir, ["--literal-pathspecs", "checkout", "HEAD", "--", t]);
    else rmSync(join(projectDir, t), { force: true });
  }
}

/**
 * タスクのテストを、承認時に退避した中身で作業ツリーに戻す。中身が承認時と同じファイルはそのままにする。
 * 退避したファイルがない・承認時と違うときは例外（作業ツリーのファイルが承認時と同じなら退避したものは見ない）。
 * 戻したパスを返す。
 */
export function restoreTests(projectDir, run, task, approval) {
  const dir = runPaths(projectDir, run).tests;
  const recorded = approval.tests ?? {};
  const restored = [];
  for (const t of task.tests) {
    if (!recorded[t]) throw new Error(`テスト ${t} の承認時のハッシュがない`);
    const file = join(projectDir, t);
    if (existsSync(file) && sha256Of(readFileSync(file)) === recorded[t]) continue;
    const saved = join(dir, t);
    if (!existsSync(saved) || sha256Of(readFileSync(saved)) !== recorded[t]) {
      throw new Error(`退避したテスト ${t} がない、または承認時と違う`);
    }
    mkdirSync(dirname(file), { recursive: true });
    copyFileSync(saved, file);
    restored.push(t);
  }
  return restored;
}

/**
 * 契約の下書きに対する人間のレビュー結果を .tasque/plan.draft.reviews.json に1回分追記する。
 * text は読んだ原文（末尾の改行は呼び出し側で除く）。draft_digest は記録時点の下書きのハッシュ。
 * 下書きが読めない、または text が空なら何も書かない。承認時に approvePlan が reviews.json に移す。
 */
export function appendReview(projectDir, { verdict, text }, { now = new Date() } = {}) {
  if (!REVIEW_VERDICTS.includes(verdict)) throw new Error(`verdict が不正: ${verdict}`);
  if (typeof text !== "string" || text.trim() === "") throw new Error("text が空");
  const digest = draftDigest(projectDir);
  if (digest === null) throw new Error(".tasque/plan.draft.json が読めない");

  const file = draftPaths(projectDir).reviews;
  const list = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
  const entry = { at: now.toISOString(), verdict, text, draft_digest: digest };
  list.push(entry);
  writeFileSync(file, JSON.stringify(list, null, 2) + "\n");
  return entry;
}

/**
 * 検査（SubagentStop）と Red 確認を通った下書きだけを承認する。CLI（approve.mjs）はこちらを使う。
 * 検査結果が ok で、検査時・Red 確認時・現在の契約とテストのハッシュがすべて一致することを要求する。
 * uncertain の decision はハッシュに含めないので、レビュー中に埋めても一致する。
 */
export function approveChecked(projectDir, plan, opts = {}) {
  const paths = draftPaths(projectDir);
  const check = readJson(paths.check);
  const red = readJson(paths.red);
  const current = planDigest(projectDir, plan);
  const problems = [];
  if (check?.ok !== true) problems.push("下書きの検査が通っていない");
  if (!check?.digest || check.digest !== current) problems.push("検査後に契約かテストが変わっている");
  if (!red?.digest || red.digest !== current) problems.push("Red 確認後に契約かテストが変わっている（または Red 確認をしていない）");
  if (problems.length > 0) throw new Error(`${problems.join("。")}。検査と Red 確認をやり直して`);
  return approvePlan(projectDir, plan, opts);
}

/**
 * 凍結した契約を読み、承認時のハッシュと一致することを確かめて返す。一致しなければ例外。
 */
export function loadApproved(projectDir, run) {
  return loadApproval(projectDir, run).plan;
}

/**
 * 凍結した契約と承認記録を読む。契約が承認時のハッシュと一致しなければ例外。
 */
export function loadApproval(projectDir, run) {
  const paths = runPaths(projectDir, run);
  const body = readFileSync(paths.approved, "utf8");
  const approval = JSON.parse(readFileSync(paths.approval, "utf8"));
  if (sha256Of(body) !== approval.sha256) {
    throw new Error(`run ${run} の承認済み契約が承認後に書き換えられている`);
  }
  return { plan: JSON.parse(body), approval };
}

/**
 * 実行中に見つかった不確実な点をエスカレーションとして追記する。契約そのものには触れない。
 */
export function appendEscalation(projectDir, run, { task, q, context = "" }, { now = new Date() } = {}) {
  const plan = loadApproved(projectDir, run);
  if (!plan.tasks.some((t) => t.id === task)) throw new Error(`run ${run} にタスク ${task} はない`);
  if (typeof q !== "string" || q.trim() === "") throw new Error("q が空");

  const paths = runPaths(projectDir, run);
  const list = existsSync(paths.escalations) ? JSON.parse(readFileSync(paths.escalations, "utf8")) : [];
  const entry = { task, q, context, raised_by: "implementer", raised_at: now.toISOString() };
  list.push(entry);
  writeFileSync(paths.escalations, JSON.stringify(list, null, 2) + "\n");
  return entry;
}

/**
 * 人間の回答を、そのタスクの未回答のエスカレーションのうち最後の1件に記録する。回答済みの項目は変えない。
 * answer は読んだ原文（末尾の改行は呼び出し側で除く）。空なら何も書かない。
 */
export function recordAnswer(projectDir, run, { task, answer }, { now = new Date() } = {}) {
  if (typeof answer !== "string" || answer.trim() === "") throw new Error("answer が空");
  loadApproved(projectDir, run);

  const file = runPaths(projectDir, run).escalations;
  if (!existsSync(file)) throw new Error(`run ${run} に escalations.json がない`);
  const list = JSON.parse(readFileSync(file, "utf8"));
  const index = list.findLastIndex((e) => e.task === task && !("answer" in e));
  if (index === -1) throw new Error(`タスク ${task} に未回答のエスカレーションがない`);

  list[index] = { ...list[index], answer, answered_at: now.toISOString() };
  writeFileSync(file, JSON.stringify(list, null, 2) + "\n");
  return list[index];
}

/**
 * ランを回して気づいた tasque の課題の自由記述を、notes.md に1回分追記する。前に書いた分は変えない。
 * 1回分ごとの境目と日時が分かるよう、前に `<!-- note <日時> -->` の行を置く（見出しにすると本文の見出しと紛れるため）。
 * text が空、または承認済みのランでなければ何も書かない。
 */
export function appendNote(projectDir, run, text, { now = new Date() } = {}) {
  if (typeof text !== "string" || text.trim() === "") throw new Error("ノートが空");
  loadApproved(projectDir, run);

  const file = runPaths(projectDir, run).notes;
  const before = existsSync(file) ? readFileSync(file, "utf8") : "";
  const gap = before === "" ? "" : before.endsWith("\n") ? "\n" : "\n\n";
  appendFileSync(file, `${gap}<!-- note ${now.toISOString()} -->\n\n${text.trimEnd()}\n`);
}

/**
 * ランの追補（人間が許した例外）を読む。なければ空配列。
 */
export function loadAmendments(projectDir, run) {
  const file = runPaths(projectDir, run).amendments;
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
}

/**
 * エスカレーションへの人間の回答で許された例外を、契約の追補として1件追記する。承認済みの契約は書き換えない。
 * escalation は escalations.json の 1 始まりの番号で、同じタスクの回答済みの項目でなければならない。
 * 省略すると、そのタスクの回答済みの項目のうち最後のものを使う。
 * パスは1ファイルずつ正規形で書き、保護パスは開けない。種類ごとに次を確かめる。
 * - delete: 追跡済みのファイルそのままの名前で、どのタスクのテストでもなく、どのタスクでもまだ消す予定にない
 * - edit_denied: このタスクの deny に一致し、テストではない（テストは edit_test で開ける）
 * - edit_test: どれかのタスクの tests に挙がった名前そのまま
 * accept_red はパスを持たない。path を渡すと例外で、同じタスクに2件は記録しない。
 */
export function appendAmendment(projectDir, run, { task, kind, path, escalation }, { now = new Date() } = {}) {
  const plan = loadApproved(projectDir, run);
  const target = plan.tasks.find((t) => t.id === task);
  if (!target) throw new Error(`run ${run} にタスク ${task} はない`);
  if (!AMENDMENT_KINDS.includes(kind)) throw new Error(`kind は ${AMENDMENT_KINDS.join(" / ")} のいずれか`);

  const escalations = readJson(runPaths(projectDir, run).escalations) ?? [];
  if (escalation === undefined) {
    escalation = escalations.findLastIndex((e) => e.task === task && "answer" in e) + 1;
    if (escalation === 0) throw new Error(`タスク ${task} に回答済みのエスカレーションがない`);
  }
  const source = Number.isInteger(escalation) ? escalations[escalation - 1] : undefined;
  if (!source) throw new Error(`エスカレーション ${escalation} はない`);
  if (source.task !== task) throw new Error(`エスカレーション ${escalation} は ${source.task} のもの`);
  if (!("answer" in source)) throw new Error(`エスカレーション ${escalation} はまだ回答されていない`);

  if (PATHLESS_AMENDMENT_KINDS.includes(kind)) {
    if (path !== undefined) throw new Error(`${kind} の追補にはパスを渡さない`);
    const amendments = loadAmendments(projectDir, run);
    if (amendments.some((a) => a.task === task && a.kind === kind)) throw new Error(`${task} の ${kind} の追補はもうある`);
    return writeAmendment(projectDir, run, amendments, { task, kind, escalation, at: now.toISOString() });
  }

  if (typeof path !== "string" || path === "") throw new Error("path が空");
  const shape = canonicalPathError(path, { glob: false });
  if (shape) throw new Error(`${path}: ${shape}`);
  const guarded = guardedKind(path);
  if (guarded) throw new Error(`${path}: ${guarded}は追補でも開けない`);

  const amendments = loadAmendments(projectDir, run);
  if (amendments.some((a) => a.task === task && a.kind === kind && a.path === path)) {
    throw new Error(`${task} の ${kind} の追補に ${path} はもうある`);
  }
  const owner = testOwner(path, plan);
  if (kind === "delete") {
    if (!isTrackedAs(projectDir, path)) throw new Error(`${path} は追跡済みのファイルではない。git に載っている名前のまま書く`);
    if (owner) throw new Error(`${path} は ${owner.id} の受け入れテスト。消せない`);
    const planned = plan.tasks.find((t) => declaredDeletes(t, amendments).some((p) => isSamePath(p, path)));
    if (planned) throw new Error(`${path} は ${planned.id} で消す予定`);
  } else if (kind === "edit_denied") {
    if (owner) throw new Error(`${path} は ${owner.id} の受け入れテスト。edit_test で開ける`);
    if (!isDenied(path, target)) throw new Error(`${path} は ${task} の deny に一致しない。追補は要らない`);
  } else if (!plan.tasks.some((t) => t.tests.includes(path))) {
    throw new Error(`${path} はどのタスクの tests にもない。tests に挙がった名前のまま書く`);
  }

  return writeAmendment(projectDir, run, amendments, { task, kind, path, escalation, at: now.toISOString() });
}

function writeAmendment(projectDir, run, amendments, entry) {
  amendments.push(entry);
  writeFileSync(runPaths(projectDir, run).amendments, JSON.stringify(amendments, null, 2) + "\n");
  return entry;
}

export class ContractError extends Error {
  constructor(errors) {
    super(errors.join("\n"));
    this.errors = errors;
  }
}

export function sha256Of(data) {
  return createHash("sha256").update(data).digest("hex");
}
