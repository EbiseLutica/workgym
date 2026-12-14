import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { git, headCommit } from "./git.mjs";
import { loadApproved, runPaths } from "./run.mjs";

/**
 * ランの区切りのコミットを作る。
 * - tests: 承認後、全タスクの tests に挙げたパスだけをコミットする。件名は「<prefix> <run> の受け入れテスト」。どのタスクの tests も空ならコミットしない
 * - task: タスクの post の結果（通ったもの）の diff.changed から diff.deleted を除いたパスだけを git add してコミットする。
 *   diff.deleted は post が git rm でステージ済み。件名は「<prefix> <タスクの title>」、本文は「tasque <run> <id>」
 * trailers は最後の段落に1行ずつ書く（セッションの帰属表記など）。
 * ステージに、コミットするはずのパス以外が載っていれば、何もコミットせず例外。
 * 返り値: { commit, subject, paths }。コミットしなかったときは commit が null。
 */
export function commitRun(projectDir, run, { task, tests = false, prefix, trailers = [] }) {
  if (!prefix || !prefix.trim()) throw new Error("prefix は空にできない");
  const plan = loadApproved(projectDir, run);

  let paths;
  let expected;
  let subject;
  let body = null;
  if (tests) {
    paths = [...new Set(plan.tasks.flatMap((t) => t.tests))];
    expected = paths;
    subject = `${prefix.trim()} ${run} の受け入れテスト`;
    if (paths.length === 0) return { commit: null, subject, paths };
  } else {
    const t = plan.tasks.find((x) => x.id === task);
    if (!t) throw new Error(`run ${run} にタスク ${task} はない`);
    const file = join(runPaths(projectDir, run).dir, "tasks", `${task}.post.json`);
    if (!existsSync(file)) throw new Error(`${task} の post の結果がない。先に verify --phase post を通す`);
    const post = JSON.parse(readFileSync(file, "utf8"));
    if (!post.ok) throw new Error(`${task} の最後の post は通っていない`);
    const deleted = post.diff.deleted ?? [];
    paths = post.diff.changed.filter((p) => !deleted.includes(p));
    expected = [...paths, ...deleted];
    subject = `${prefix.trim()} ${t.title}`;
    body = `tasque ${run} ${task}`;
  }

  if (paths.length > 0) git(projectDir, ["add", "--", ...paths]);
  const staged = git(projectDir, ["diff", "--cached", "--name-only", "--relative", "-z"]).split("\0").filter(Boolean);
  const extra = staged.filter((p) => !expected.includes(p));
  if (extra.length > 0) throw new Error(`コミットするはずのないパスがステージにある: ${extra.join(", ")}`);
  if (staged.length === 0) throw new Error("コミットする変更がない");

  const message = ["-m", subject];
  if (body) message.push("-m", body);
  if (trailers.length > 0) message.push("-m", trailers.join("\n"));
  git(projectDir, ["commit", "-q", ...message]);
  return { commit: headCommit(projectDir), subject, paths };
}
