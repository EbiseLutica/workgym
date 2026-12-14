import { posix } from "node:path";
import { canonicalPathError, isSamePath, toNfcLowerPath } from "./paths.mjs";

/**
 * 契約の検証段階。
 * - draft: planner が書き終えた直後。構造だけを検査する
 * - ready: 人間の承認後。uncertain がすべて決定済みであることも要求する
 */
export const STAGES = ["draft", "ready"];

const RAISED_BY = ["planner", "plan-reviewer", "implementer"];

export const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** タスク ID の形式。ファイル名に使うため run id と同じ制約にする。 */
export const TASK_ID = RUN_ID;

/**
 * summary の文字数の上限。summary はレビュー用のページで人間が最初に読む要約で、長くなると要約の役に立たないので検査する。
 */
export const SUMMARY_LIMITS = { plan: 200, task: 120 };

/**
 * パスが glob のいずれかに一致するかを返す。パスはプロジェクトルートからの POSIX 相対パスを前提とする。
 */
export function matchesAny(path, globs) {
  return globs.some((g) => posix.matchesGlob(path, g));
}

/**
 * パスが allow に一致し、deny に一致しないか（タスクの想定範囲に入るか）を返す。契約の検査で、テストが想定範囲に入っていないかを見るのに使う。
 * 大文字小文字の違いや Unicode の正規化の違い（macOS の NFD など）で deny をすり抜けられないよう、
 * deny はパスと glob の両方を toNfcLowerPath で揃えて照合する。
 * allow は揃えずに照合する。テストの書き換えは、ガードと verify が別に（大文字小文字などを揃えて）止めるため。
 */
export function isAllowed(path, task) {
  return matchesAny(path, task.allow) && !isDenied(path, task);
}

/**
 * パスがタスクの deny に一致するかを返す。照合は isAllowed と同じく toNfcLowerPath で揃えて行う。
 * allow は想定範囲の目安で、外れても止めないが、deny は implementer に書かせない。
 */
export function isDenied(path, task) {
  const deny = (task.deny ?? []).map(toNfcLowerPath);
  return matchesAny(toNfcLowerPath(path), deny);
}

/**
 * パスがどれかのタスクの受け入れテストなら、そのタスクを返す。なければ undefined。
 * plan か tasks の配列を受け取る。
 */
export function testOwner(path, planOrTasks) {
  const tasks = Array.isArray(planOrTasks) ? planOrTasks : planOrTasks.tasks;
  return tasks.find((t) => (t.tests ?? []).some((x) => isSamePath(x, path)));
}

/**
 * パスがどれかのタスクの受け入れテストかを返す。
 */
export function isTestPath(path, planOrTasks) {
  return testOwner(path, planOrTasks) !== undefined;
}

/**
 * どの階層にあっても tasque-loop のエージェントに書かせない名前（小文字）。
 * - ディレクトリ: git の内部状態と Claude Code の設定
 * - ファイル: 後続のエージェントに読み込まれる指示ファイル（入れ子の CLAUDE.md を含む）
 * glob の ** はドットで始まるディレクトリをまたがないため、パスの要素ごとに照合する。
 */
const PROTECTED_DIRS = [".git", ".claude"];
const PROTECTED_FILES = ["claude.md", "claude.local.md"];

/**
 * toNfcLowerPath で正規化したプロジェクト相対パスが、.git・.claude の中か、CLAUDE.md・CLAUDE.local.md を指すか。
 */
export function isProtectedPath(lowerRel) {
  const parts = lowerRel.split("/");
  return parts.some((c) => PROTECTED_DIRS.includes(c)) || PROTECTED_FILES.includes(parts.at(-1));
}

/** tasque の制御ファイルと設定（小文字の glob）。planner も implementer も書き換えられず、契約の delete にも書けない。 */
export const CONTROL_PATHS = [".tasque/**", "tasque.config.json"];

/**
 * どの階層にあっても implementer に書かせず、契約の delete にも書けないファイル名（小文字）。
 * .gitignore は書いた後のファイルを検査から隠せるため。
 */
export const HIDING_FILES = [".gitignore"];

/**
 * パス（allow は glob）がガードで常に書き込みを拒否される対象（保護パス、tasque の制御ファイルと設定、.gitignore）なら、
 * その種類を返す。対象でなければ null。契約の allow と delete に書かせないためと、
 * ガードを通らない経路（受け入れコマンドなど）で入った変更を verify で落とすために使う。
 * glob は書かれた要素の名前で照合するので、ワイルドカードで保護対象に当たりうる書き方までは拾わない（そちらはガードが拒否する）。
 */
export function guardedKind(p) {
  const lower = toNfcLowerPath(p);
  if (isProtectedPath(lower)) return ".git・.claude の中や CLAUDE.md";
  if (matchesAny(lower, CONTROL_PATHS)) return "tasque の制御ファイルと設定";
  if (HIDING_FILES.includes(lower.split("/").at(-1))) return ".gitignore";
  return null;
}

/**
 * ラン単位の契約（plan）を検証し、エラーメッセージの配列を返す。空配列なら妥当。
 */
export function validatePlan(plan, { stage = "draft" } = {}) {
  if (!STAGES.includes(stage)) throw new Error(`unknown stage: ${stage}`);
  const errors = [];
  const err = (where, msg) => errors.push(`${where}: ${msg}`);

  if (!isObject(plan)) return ["plan: オブジェクトではない"];
  if (plan.version !== 1) err("version", "1 でなければならない");
  for (const key of ["run", "request", "base"]) {
    if (!isNonEmptyString(plan[key])) err(key, "空でない文字列が必要");
  }
  if (isNonEmptyString(plan.run) && !RUN_ID.test(plan.run)) {
    err("run", "英数字と . _ - だけで構成する（ディレクトリ名に使うため）");
  }
  checkSummary(plan.summary, SUMMARY_LIMITS.plan, "summary", err);
  if (!Array.isArray(plan.tasks) || plan.tasks.length === 0) {
    err("tasks", "1件以上の配列が必要");
    return errors;
  }

  const seen = new Set();
  plan.tasks.forEach((task, i) => {
    const where = `tasks[${i}]${isNonEmptyString(task?.id) ? `(${task.id})` : ""}`;
    if (!isObject(task)) return err(where, "オブジェクトではない");

    if (!isNonEmptyString(task.id)) err(where, "id が必要");
    else if (!TASK_ID.test(task.id)) err(where, "id は英数字と . _ - だけで構成する（ファイル名に使うため）");
    else if (seen.has(task.id)) err(where, `id ${task.id} が重複している`);

    for (const key of ["title", "goal"]) {
      if (!isNonEmptyString(task[key])) err(where, `${key} が必要`);
    }
    checkSummary(task.summary, SUMMARY_LIMITS.task, `${where}.summary`, err);

    // depends_on は予約フィールド。実行順には使わず、参照先が前方のタスクであることだけを確かめる
    checkStringArray(task.depends_on ?? [], `${where}.depends_on`, err);
    for (const dep of task.depends_on ?? []) {
      if (!seen.has(dep)) err(`${where}.depends_on`, `${dep} はこのタスクより前に定義されていない`);
    }

    if (checkStringArray(task.allow, `${where}.allow`, err, { nonEmpty: true })) {
      for (const g of task.allow) {
        checkCanonical(g, `${where}.allow`, err);
        const kind = guardedKind(g);
        if (kind) err(`${where}.allow`, `${g}: ${kind}は implementer が書き換えられないので、allow に書けない`);
      }
    }
    if (checkStringArray(task.deny ?? [], `${where}.deny`, err)) {
      (task.deny ?? []).forEach((g) => checkCanonical(g, `${where}.deny`, err));
    }
    checkStringArray(task.out_of_scope, `${where}.out_of_scope`, err);

    if (checkStringArray(task.delete ?? [], `${where}.delete`, err)) {
      for (const p of task.delete ?? []) {
        checkCanonical(p, `${where}.delete`, err, { glob: false });
        const kind = guardedKind(p);
        if (kind) err(`${where}.delete`, `${p}: ${kind}は消せない`);
      }
    }

    if (checkStringArray(task.tests, `${where}.tests`, err)) {
      task.tests.forEach((t) => checkCanonical(t, `${where}.tests`, err, { glob: false }));
    }

    if (!Array.isArray(task.acceptance)) err(`${where}.acceptance`, "配列が必要");
    else {
      if (task.tests?.length > 0 && task.acceptance.length === 0) {
        err(`${where}.acceptance`, "tests があるのに受け入れコマンドがない");
      }
      task.acceptance.forEach((a, j) => {
        const w = `${where}.acceptance[${j}]`;
        if (!isNonEmptyString(a?.cmd)) err(w, "cmd が必要");
        if (!isNonEmptyString(a?.why)) err(w, "why が必要");
        if (a?.cwd !== undefined) {
          if (!isNonEmptyString(a.cwd)) err(w, "cwd は空でない文字列");
          else checkCanonical(a.cwd, `${w}.cwd`, err, { glob: false });
        }
      });
    }

    if (!Array.isArray(task.uncertain)) err(`${where}.uncertain`, "配列が必要");
    else {
      task.uncertain.forEach((u, j) => {
        const w = `${where}.uncertain[${j}]`;
        if (!isNonEmptyString(u?.q)) err(w, "q が必要");
        if (!RAISED_BY.includes(u?.raised_by)) err(w, `raised_by は ${RAISED_BY.join(" / ")} のいずれか`);
        if (u?.decision !== null && typeof u?.decision !== "string") err(w, "decision は文字列か null");
        if (stage === "ready" && !isNonEmptyString(u?.decision)) err(w, "未決定のまま");
      });
    }

    if (isNonEmptyString(task.id)) seen.add(task.id);
  });

  checkTestsAcrossTasks(plan.tasks, err);
  checkDeletesAcrossTasks(plan.tasks, err);
  return errors;
}

/**
 * 承認後に人間が許した例外（契約の追補）の種類。保護パスはどの種類でも開けない。
 * - delete: 追跡済みのファイルの削除。契約の delete と同じく、post が git rm する
 * - edit_denied: deny に一致するファイルの編集
 * - edit_test: 受け入れテストの編集
 * - accept_red: pre の Red 確認の不合格（実装前に受け入れコマンドが落ちないこと）を許す。パスを持たず、タスク単位で記録する
 */
export const AMENDMENT_KINDS = ["delete", "edit_denied", "edit_test", "accept_red"];

/**
 * パスを持たない（タスク単位で記録する）追補の種類。
 */
export const PATHLESS_AMENDMENT_KINDS = ["accept_red"];

/**
 * 追補のうち、タスクと種類が一致するもののパス。
 * 追補は例外を開ける側なので、照合は書かれた名前との完全一致で行う（別の書き方では開かない）。
 */
export function amendedPaths(amendments, taskId, kind) {
  return amendments.filter((a) => a.task === taskId && a.kind === kind).map((a) => a.path);
}

/**
 * タスクで消すファイル。契約の delete と、削除の追補を合わせたもの。
 */
export function declaredDeletes(task, amendments = []) {
  return [...(task.delete ?? []), ...amendedPaths(amendments, task.id, "delete")];
}

/**
 * パスがタスクで消すファイル（契約の delete か削除の追補）か。delete は追跡済みの名前そのままであることを検査済みなので、
 * 完全一致で照合する（大文字小文字を区別するファイルシステムで、宣言のない別のファイルの削除を宣言どおりと取り違えないため）。
 */
export function isDeclaredDelete(path, task, amendments = []) {
  return declaredDeletes(task, amendments).includes(path);
}

/**
 * ラン全体での delete の検査。
 * - 同じファイルを2つのタスク（または同じタスク内で2回）で消さない
 * - どのタスクの受け入れテストも消さない
 */
function checkDeletesAcrossTasks(tasks, err) {
  const valid = tasks.filter((t) => isObject(t) && Array.isArray(t.delete) && t.delete.every(isNonEmptyString));
  const listed = [];
  for (const task of valid) {
    for (const p of task.delete) {
      const dup = listed.find((x) => isSamePath(x.path, p));
      if (dup) err(`${label(task)}.delete`, `${p} は ${label(dup.task)} の delete と重複している`);
      else listed.push({ path: p, task });
      const owner = tasks.find((t) => isObject(t) && Array.isArray(t.tests) && t.tests.some((x) => isSamePath(x, p)));
      if (owner) err(`${label(task)}.delete`, `${p} は ${label(owner)} の受け入れテスト`);
    }
  }
}

/**
 * ラン全体での受け入れテストの検査。
 * - 同じテストファイルを2つのタスク（または同じタスク内で2回）に挙げない
 * - どのタスクの allow（deny を除く）も、どのタスクのテストにも一致しない（テストは実装の想定範囲に含めない）
 */
function checkTestsAcrossTasks(tasks, err) {
  const valid = tasks.filter(
    (t) => isObject(t) && Array.isArray(t.tests) && t.tests.every(isNonEmptyString),
  );
  const listed = [];
  for (const task of valid) {
    for (const t of task.tests) {
      const dup = listed.find((x) => isSamePath(x.path, t));
      if (dup) err(`${label(task)}.tests`, `${t} は ${label(dup.task)} の tests と重複している`);
      else listed.push({ path: t, task });
    }
  }
  for (const writer of tasks.filter((t) => isObject(t) && Array.isArray(t.allow) && t.allow.every(isNonEmptyString))) {
    const deny = Array.isArray(writer.deny) && writer.deny.every(isNonEmptyString) ? writer.deny : [];
    for (const { path, task } of listed) {
      if (isAllowed(path, { allow: writer.allow, deny })) {
        const whose = task === writer ? "" : `（${label(task)} のテスト）`;
        err(`${label(writer)}.allow`, `${path}${whose} が allow に含まれている（テストは実装の想定範囲に含めない）`);
      }
    }
  }
}

function label(task) {
  return isNonEmptyString(task.id) ? task.id : "tasks[?]";
}

function isObject(v) {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isNonEmptyString(v) {
  return typeof v === "string" && v.trim().length > 0;
}

function checkSummary(v, limit, where, err) {
  if (!isNonEmptyString(v)) return err(where, "空でない文字列が必要");
  const length = [...v].length;
  if (length > limit) err(where, `${length} 文字ある。${limit} 文字以内の1〜2文にする（細かい仕様は goal に書く）`);
}

function checkStringArray(v, where, err, { nonEmpty = false } = {}) {
  if (!Array.isArray(v) || !v.every(isNonEmptyString)) {
    err(where, "空でない文字列の配列が必要");
    return false;
  }
  if (nonEmpty && v.length === 0) {
    err(where, "1件以上必要");
    return false;
  }
  return true;
}

function checkCanonical(p, where, err, opts) {
  const msg = canonicalPathError(p, opts);
  if (msg) err(where, `${p}: ${msg}`);
}
