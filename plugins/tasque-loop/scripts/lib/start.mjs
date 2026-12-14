import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { checkWorktree } from "./check-worktree.mjs";
import { reviewerSettings } from "./codex-review.mjs";
import { CONFIG_FILE } from "./config.mjs";
import { resolveProjectDir } from "./git.mjs";
import { verifyBaseline } from "./verify.mjs";

const REOPEN = "ワークツリーありで開き直す（デスクトップアプリならワークツリーありでセッションを開始、CLI なら claude --worktree）";

/**
 * ランを始める前の確かめをまとめて行う。cwd はセッションの cwd（ワークツリーのルートか、その中のプロジェクト）。
 * 1. プロジェクトディレクトリ: フックやほかの CLI と同じく resolveProjectDir で決める（envProjectDir は CLAUDE_PROJECT_DIR）。
 *    そこに tasque.config.json がなければ、プロジェクトの場所を聞く（projectConfirmed なら聞かない）
 * 2. ワークツリー: リンクされたワークツリーで、.tasque/current がなく、未コミットの変更がないこと
 * 3. 基点: base（なければ origin/HEAD の指すブランチ）を origin、なければローカルのブランチで引き、HEAD がその子孫であること
 * 4. レビュワーの設定（codex モードならサインイン済みか）。設定の誤りやサインインしていないことも ask に入れる
 * 5. 基点の記録と全体テスト（verify baseline）
 * 4 と 5 は、それまでに聞くことがあれば行わない。
 * 返り値の ask が空でなければ、人間に聞くか止まる理由。git のエラーは例外。
 * baseOnly なら 3 だけを行う（人間が base を直したときの確かめ直し）。
 */
export async function startRun(
  cwd,
  { envProjectDir, projectConfirmed = false, base, baseOnly = false, reviewer = reviewerSettings, baseline = verifyBaseline } = {},
) {
  const projectDir = resolveProjectDir({ cwd, envProjectDir });
  const result = { project_dir: projectDir, base: null, base_ref: null, ask: [], warnings: [] };
  const ask = (reason) => result.ask.push(reason);

  if (!projectConfirmed && !existsSync(join(projectDir, CONFIG_FILE))) {
    ask(
      `プロジェクトディレクトリ ${projectDir} に ${CONFIG_FILE} がない。ここがプロジェクトで正しいかを人間に確かめ、正しければ --project-confirmed を付けて実行し直す。` +
        "プロジェクトがサブディレクトリにあるなら、そのディレクトリに cd して実行し直す",
    );
    return finish(result);
  }

  if (!baseOnly) {
    for (const reason of checkWorktree(projectDir)) ask(`${reason}。${REOPEN}`);
  }

  Object.assign(result, resolveBase(projectDir, base, ask));
  if (baseOnly) return finish(result);

  if (result.ask.length > 0) return finish(result);
  try {
    result.reviewer = reviewer();
  } catch (e) {
    ask(`レビュワーの設定を使えない: ${e.message}`);
    return finish(result);
  }

  const b = await baseline(projectDir);
  result.baseline = b;
  result.warnings.push(...(b.warnings ?? []));
  if (!b.ok) ask("基点で全体テストが落ちる。直してから始めるかを人間に聞く");
  return finish(result);
}

/**
 * 基点のブランチ名と、比べる ref を決め、HEAD がその先端の子孫かを確かめる。決められなければ ask に理由を足す。
 */
function resolveBase(projectDir, explicit, ask) {
  let base = explicit;
  if (!base) {
    const r = spawnSync("git", ["symbolic-ref", "-q", "refs/remotes/origin/HEAD"], { cwd: projectDir, encoding: "utf8" });
    const m = r.status === 0 ? r.stdout.trim().match(/^refs\/remotes\/origin\/(.+)$/) : null;
    if (!m) {
      ask("基点を決められない（origin/HEAD がない）。人間に基点のブランチを聞き、--base で渡して実行し直す");
      return {};
    }
    base = m[1];
  }
  const ref = [`refs/remotes/origin/${base}`, `refs/heads/${base}`].find((candidate) => {
    const r = spawnSync("git", ["rev-parse", "--verify", "--quiet", candidate], { cwd: projectDir, encoding: "utf8" });
    if (r.status === 0) return true;
    if (r.status === 1 && !r.error) return false;
    throw new Error(`git rev-parse ${candidate} が失敗した: ${(r.error?.message ?? r.stderr).trim()}`);
  });
  if (!ref) {
    ask(`基点 ${base} が origin にもローカルにもない。人間に聞く`);
    return { base };
  }
  const r = spawnSync("git", ["merge-base", "--is-ancestor", ref, "HEAD"], { cwd: projectDir, encoding: "utf8" });
  if (r.status === 1) ask(`HEAD が基点 ${ref} の先端の子孫ではない（基点からずれている）。人間に聞く`);
  else if (r.status !== 0) throw new Error(`git merge-base が失敗した: ${(r.error?.message ?? r.stderr).trim()}`);
  return { base, base_ref: ref };
}

function finish(result) {
  return { ok: result.ask.length === 0, ...result };
}
