import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { git } from "./git.mjs";
import { isSamePath } from "./paths.mjs";
import { DISPOSITIONS, reviewRounds, SEVERITIES } from "./review.mjs";
import { loadApproval, runPaths, taskFile } from "./run.mjs";

/**
 * 台帳の場所。TASQUE_LEDGER_DIR があればそれ、なければ ~/.tasque/ledger。
 */
export function ledgerDir(env = process.env) {
  return env.TASQUE_LEDGER_DIR || join(homedir(), ".tasque", "ledger");
}

/**
 * プロジェクトの名前。元のリポジトリのルートのディレクトリ名（ワークツリーでは git の共通ディレクトリの親）に、
 * リポジトリのルートからプロジェクトまでのパスを / でつないだもの。モノレポの別プロジェクトと run の ID が重ならないようにする。
 */
export function projectName(projectDir) {
  const common = git(projectDir, ["rev-parse", "--path-format=absolute", "--git-common-dir"]).trim();
  const repo = basename(dirname(common));
  const prefix = git(projectDir, ["rev-parse", "--show-prefix"]).trim().replace(/\/$/, "");
  return prefix ? `${repo}/${prefix}` : repo;
}

/**
 * ランの記録を1件にまとめる。承認済みのランでなければ例外。
 * post の試行とレビューは tasks/ の記録から、PR のサイズは tasks/pr.json から、人間の判断は承認済みの契約と reviews.json・escalations.json から取る。
 * 契約のレビュー（plan_review）は plan-review.json から、重大度ごとの指摘の数と uncertain の候補の数を取る。
 * 記録がないものは、回数は 0、一覧は空、PR と plan_review は null にする。時刻は持たない（台帳のコミット時刻で分かる）。
 */
export function buildRecord(projectDir, run) {
  const { plan } = loadApproval(projectDir, run);
  const paths = runPaths(projectDir, run);

  const tasks = plan.tasks.map((task) => {
    const history = readOptional(taskFile(projectDir, run, task.id, ".post-history.json")) ?? [];
    const rounds = reviewRounds(projectDir, run, task.id).map((r) => r.findings);
    const all = rounds.flat();
    return {
      id: task.id,
      title: task.title,
      post: { attempts: history.length, failed: history.map((h) => h.failed) },
      scope_violations: [...new Set(history.flatMap((h) => h.scope_outside))],
      review: {
        rounds: rounds.length,
        by_severity: countBy(all, "severity", SEVERITIES),
        by_disposition: countBy(all, "disposition", DISPOSITIONS),
        late: rounds[1]?.length ?? 0,
      },
    };
  });

  const pr = readOptional(join(paths.dir, "tasks", "pr.json"));
  const reviews = readOptional(paths.reviews) ?? [];
  const escalations = readOptional(paths.escalations) ?? [];
  const planReview = readOptional(paths.planReview);

  return {
    project: projectName(projectDir),
    run,
    plan_review: planReview
      ? { by_severity: countBy(planReview.findings, "severity", SEVERITIES), uncertain: planReview.uncertain.length }
      : null,
    tasks,
    pr: pr?.diff ? { lines: pr.diff.lines, files: pr.diff.files, deleted: pr.diff.deleted?.length ?? 0 } : null,
    human: {
      reviews: reviews.map(({ at, verdict, text }) => ({ at, verdict, text })),
      decisions: plan.tasks.flatMap((t) => t.uncertain.map((u) => ({ task: t.id, q: u.q, decision: u.decision }))),
      escalations: escalations.map((e) => ({ task: e.task, q: e.q, answer: "answer" in e ? e.answer : null })),
      amendments: (readOptional(paths.amendments) ?? []).map(({ task, kind, path, escalation }) => ({ task, kind, path, escalation })),
    },
  };
}

/**
 * ランを台帳の <project>/<run>/ に書き、そのランのパスだけを台帳のリポジトリにコミットする。承認済みのランでなければ例外。
 * raw/ は .tasque/runs/<run>/ の今の内容に置き換える（コピー元で消えたファイルも消す）。
 * ただし退避したテスト（tests/）は写さない（中身はプロジェクトの履歴に残り、台帳に置くと大きなフィクスチャまで溜まるため）。record.json は buildRecord の集計で作り直す。
 * 台帳がない、または空のディレクトリなら git init する。中身のあるディレクトリが git リポジトリのルートでなければ例外（既存のディレクトリを勝手に git 管理にしない）。
 * raw/ と record.json を書いたあとでそのランのパスを git add -A し、HEAD と比べて変わりがなければコミットせず committed: false を返す（前回のコミット失敗で残ったファイルも拾う）。
 * コミットに失敗したら書いたファイルは残したまま例外にする。原因を確かめてから同じ呼び方でやり直す。
 * 名前とメールは台帳のリポジトリの設定を使い、なければ tasque-loop / tasque-loop@localhost にする。
 */
export function writeRun(dir, projectDir, run) {
  loadApproval(projectDir, run);
  const summary = buildRecord(projectDir, run);
  const project = projectName(projectDir);
  const rel = `${project}/${run}`;
  const fresh = !existsSync(dir) || readdirSync(dir).length === 0;
  if (!fresh) assertLedgerRoot(dir);

  if (fresh) {
    mkdirSync(dir, { recursive: true });
    git(dir, ["init", "-q"]);
  }

  const runDir = join(dir, rel);
  mkdirSync(runDir, { recursive: true });
  rmSync(join(runDir, "raw"), { recursive: true, force: true });
  const paths = runPaths(projectDir, run);
  cpSync(paths.dir, join(runDir, "raw"), { recursive: true, filter: (src) => !isSamePath(src, paths.tests) });
  writeFileSync(join(runDir, "record.json"), JSON.stringify(summary, null, 2) + "\n");

  try {
    git(dir, ["add", "-A", "--", rel]);
    if (git(dir, ["status", "--porcelain", "--", rel]).trim() === "") return { dir: runDir, committed: false };
    git(dir, [...identityOptions(dir), "commit", "-q", "-m", `record ${project} ${run}`, "--", rel]);
  } catch (e) {
    throw new Error(`台帳のコミットに失敗した。書いたファイルは残してある。原因を確かめてから、ledger.mjs --run ${run} で記録し直すこと:${e.message}`);
  }
  return { dir: runDir, committed: true };
}

/**
 * 区切りの処理（タスクのテストのコミット・タスクのコミット・verify pr）の最後に台帳へ記録する。
 * 台帳の失敗で本来の処理を失敗にしないよう、例外は投げずに { ok: false, error } で返す。呼び出し側は警告として出す。
 * 次の区切りで成功すれば、ランの記録全体を写し直すので追いつく。
 */
export function recordLedger(projectDir, run, env = process.env) {
  try {
    return { ok: true, ...writeRun(ledgerDir(env), projectDir, run) };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

function assertLedgerRoot(dir) {
  const r = spawnSync("git", ["rev-parse", "--show-prefix"], { cwd: dir, encoding: "utf8" });
  if (r.status !== 0 || r.stdout.trim() !== "") {
    throw new Error(`台帳 ${dir} が git リポジトリのルートでない。既存のディレクトリは git 管理にせず、台帳は空のディレクトリか git リポジトリにする`);
  }
}

function identityOptions(dir) {
  const opts = [];
  if (!configValue(dir, "user.name")) opts.push("-c", "user.name=tasque-loop");
  if (!configValue(dir, "user.email")) opts.push("-c", "user.email=tasque-loop@localhost");
  return opts;
}

function configValue(dir, key) {
  const r = spawnSync("git", ["config", key], { cwd: dir, encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : "";
}

function countBy(items, key, keys) {
  return Object.fromEntries(keys.map((k) => [k, items.filter((i) => i[key] === k).length]));
}

function readOptional(file) {
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
}
