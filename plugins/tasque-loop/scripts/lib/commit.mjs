import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { InputError } from "./errors.mjs";
import { git, headCommit, repoLayout } from "./git.mjs";
import { loadApproval, runPaths } from "./run.mjs";
import { changesSince, testsTampered, workFingerprint } from "./verify.mjs";

/**
 * ランの区切りのコミットを作る。
 * - tests: 承認後、全タスクの tests に挙げたパスだけをコミットする。中身が承認時と違えばコミットしない。
 *   件名は既定で「<prefix> <run> の受け入れテスト」。どのタスクの tests も空ならコミットしない
 * - task: タスクの post の結果（通ったもの）の diff.changed から diff.deleted を除いたパスだけを git add してコミットする。
 *   diff.deleted は post が git rm でステージ済み。件名は既定で「<prefix> <タスクの title>」、本文は「tasque <run> <id>」。
 *   post の後に作業ツリーが変わっていれば（変更の一覧か中身が post のときと違えば）、検査していない変更なのでコミットしない
 * subject を渡すと、件名をそれにする（リポジトリのコミットが日本語でないときなど）。
 * trailers は最後の段落に1行ずつ書く（セッションの帰属表記など）。
 * post がない・通っていない・post の後に変わったときは InputError（post を通し直せばよい）。ほかの例外は状態の異常。
 * ステージに、コミットするはずのパス以外が載っていれば（プロジェクトの外を含む）、何もステージせずに例外。
 * タスクでは、コミットするはずのパス（post が git rm した削除を含む）がステージから欠けていても例外。
 * 返り値: { commit, subject, paths }。コミットしなかったときは commit が null。
 */
export function commitRun(projectDir, run, { task, tests = false, prefix, subject: customSubject, trailers = [] }) {
  if (!prefix?.trim() && !customSubject?.trim()) throw new Error("prefix か subject のどちらかが要る");
  const { plan, approval } = loadApproval(projectDir, run);

  let paths;
  let expected;
  let subject;
  let body = null;
  if (tests) {
    paths = [...new Set(plan.tasks.flatMap((t) => t.tests))];
    expected = paths;
    subject = `${(prefix ?? "").trim()} ${run} の受け入れテスト`;
    if (paths.length === 0) return { commit: null, subject, paths };
    const tampered = testsTampered(projectDir, plan, approval);
    if (tampered.length > 0) throw new Error(`承認後に変わったテストがある: ${tampered.join(", ")}`);
  } else {
    const t = plan.tasks.find((x) => x.id === task);
    if (!t) throw new Error(`run ${run} にタスク ${task} はない`);
    const post = loadPassedPost(projectDir, run, task);
    const deleted = post.diff.deleted ?? [];
    paths = post.diff.changed.filter((p) => !deleted.includes(p));
    expected = [...paths, ...deleted];
    subject = `${(prefix ?? "").trim()} ${t.title}`;
    body = `tasque ${run} ${task}`;
  }
  if (customSubject && customSubject.trim()) subject = customSubject.trim();

  const layout = repoLayout(projectDir);
  const staged = () =>
    git(layout.top, ["diff", "--cached", "--name-only", "--no-renames", "-z"])
      .split("\0")
      .filter(Boolean)
      .map(layout.toRel);
  const extra = staged().filter((p) => !expected.includes(p));
  if (extra.length > 0) throw new Error(`コミットするはずのないパスがステージにある: ${extra.join(", ")}`);

  if (paths.length > 0) git(projectDir, ["--literal-pathspecs", "add", "--", ...paths]);
  const now = staged();
  if (now.length === 0) throw new Error("コミットする変更がない");
  if (!tests) {
    const missing = expected.filter((p) => !now.includes(p));
    if (missing.length > 0) throw new Error(`コミットするはずのパスがステージにない: ${missing.join(", ")}`);
  }

  const message = ["-m", subject];
  if (body) message.push("-m", body);
  if (trailers.length > 0) message.push("-m", trailers.join("\n"));
  git(projectDir, ["commit", "-q", ...message]);
  return { commit: headCommit(projectDir), subject, paths };
}

/**
 * タスクの最後の post の結果を読み、通っていて、その後に作業ツリーが変わっていないことを確かめる。
 */
function loadPassedPost(projectDir, run, task) {
  const file = join(runPaths(projectDir, run).dir, "tasks", `${task}.post.json`);
  if (!existsSync(file)) throw new InputError(`${task} の post の結果がない。先に verify --phase post を通す`);
  const post = JSON.parse(readFileSync(file, "utf8"));
  if (!post.ok) throw new InputError(`${task} の最後の post は通っていない`);
  const { base, changed, fingerprint } = post.diff;
  const now = changesSince(projectDir, base);
  const same = now.length === changed.length && now.every((p, i) => p === changed[i]);
  if (!same || fingerprint !== workFingerprint(projectDir, changed)) {
    throw new InputError(`${task} の post の後に作業ツリーが変わっている。verify --phase post を通し直してからコミットする`);
  }
  return post;
}
