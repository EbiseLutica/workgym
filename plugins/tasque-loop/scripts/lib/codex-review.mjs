import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runCommand } from "./command.mjs";
import { isSamePath } from "./paths.mjs";
import { loadUserConfig, userConfigPath } from "./user-config.mjs";

/**
 * codex に代わりをさせられるエージェント。どれも読み取り専用。
 */
export const CODEX_AGENTS = ["reviewer", "plan-reviewer"];

export const CODEX_TIMEOUT_MS = 30 * 60 * 1000;

const PREAMBLE = `あなたは tasque-loop の {agent} として動く。下の「エージェントの定義」に従い、「依頼」に答える。

- ファイルは読むだけで、変更・作成・削除をしない。コマンドを使うのは読み取りと検索のためだけにする
- 定義に出てくる Read・Glob・Grep は、あなたが使えるファイルの読み取りと検索の手段に読み替える
- 最後の返答には、定義の「出力」の形の行だけを書く。前置きやまとめは書かない`;

/**
 * エージェントの定義ファイルの本文（frontmatter を除いたもの）。
 */
export function agentDefinition(agent) {
  const file = fileURLToPath(new URL(`../../agents/${agent}.md`, import.meta.url));
  return readFileSync(file, "utf8").replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "").trim();
}

/**
 * codex に渡すプロンプト。前置き・エージェントの定義・依頼（メインエージェントがサブエージェントに渡すのと同じ内容）をつなぐ。
 */
export function buildCodexPrompt(agent, request) {
  if (!CODEX_AGENTS.includes(agent)) throw new Error(`codex で動かせるのは ${CODEX_AGENTS.join("・")} だけ: ${agent}`);
  return [
    PREAMBLE.replace("{agent}", agent),
    `# エージェントの定義\n\n${agentDefinition(agent)}`,
    `# 依頼\n\n${request.trim()}`,
  ].join("\n\n") + "\n";
}

/**
 * codex exec を読み取り専用のサンドボックスで、セッションを残さずに走らせるコマンド。プロンプトは標準入力から渡す。
 */
export function codexCommand({ projectDir, model, promptFile, outFile, platform = process.platform }) {
  const q = (s) => quote(s, platform);
  return [
    "codex exec",
    "--sandbox read-only",
    "--ephemeral",
    "--color never",
    `--cd ${q(projectDir)}`,
    `--model ${q(model)}`,
    `--output-last-message ${q(outFile)}`,
    `- < ${q(promptFile)}`,
  ].join(" ");
}

function quote(s, platform) {
  if (platform === "win32") {
    if (/["%^&|<>\r\n]/.test(s)) throw new Error(`コマンドに渡せない文字を含む: ${s}`);
    return `"${s}"`;
  }
  return `'${s.replaceAll("'", `'\\''`)}'`;
}

/**
 * codex を起動するときの cwd。Windows の cmd.exe は PATH より先に cwd からコマンドを探すため、
 * implementer が書き込めるプロジェクトではなく、プラグインのディレクトリから起動する。
 */
export const CODEX_LAUNCH_DIR = fileURLToPath(new URL("../..", import.meta.url));

/**
 * ユーザー設定のレビュワーの設定（設定ファイルのパスつき）。codex モードなら、codex CLI がサインイン済みかも確かめる。
 * 設定が不正、または codex が使えなければ例外（別のレビュワーには切り替えない）。
 */
export function reviewerSettings(env = process.env) {
  const { reviewer } = loadUserConfig(env);
  if (reviewer.mode === "codex") {
    const r = spawnSync("codex login status", { cwd: CODEX_LAUNCH_DIR, shell: true, encoding: "utf8", windowsHide: true });
    if (r.error || r.status !== 0) {
      const detail = (r.error?.message || r.stderr || r.stdout || "").trim();
      throw new Error(`reviewer.mode が codex だが、codex CLI が使えないかサインインしていない（codex login status: exit ${r.status}）\n${detail}`);
    }
  }
  return { file: userConfigPath(env), ...reviewer };
}

/**
 * outFile の隣に残すプロンプトのパス（拡張子を .prompt.md に替えたもの）。
 */
export function promptPathFor(outFile) {
  return outFile.replace(/(\.[^./\\]*)?$/, ".prompt.md");
}

/**
 * 依頼のファイル・プロンプト・出力が同じファイルを指しうるなら、その理由。なければ null。
 * 書き込む前に確かめ、依頼の原文を上書きしたり消したりしないようにする。
 */
export function artifactCollision({ requestFile, outFile }) {
  const promptFile = promptPathFor(outFile);
  if (isSamePath(requestFile, outFile)) return `--request-file と --out が同じファイル: ${outFile}`;
  if (isSamePath(requestFile, promptFile)) return `--out から作るプロンプトのパスが --request-file と同じ: ${promptFile}`;
  return null;
}

/**
 * 依頼を codex でエージェントとして処理させ、最後の返答を outFile に書く。プロンプトは outFile の隣に残す（promptPathFor）。
 * codex が失敗した、タイムアウトした、返答が空なら例外。返答の形（指摘の行かどうか）はここでは確かめない。
 */
export async function runCodexAgent({ projectDir, agent, model, request, outFile, timeoutMs = CODEX_TIMEOUT_MS }) {
  const promptFile = promptPathFor(outFile);
  mkdirSync(dirname(outFile), { recursive: true });
  writeFileSync(promptFile, buildCodexPrompt(agent, request));
  rmSync(outFile, { force: true });
  const r = await runCommand(codexCommand({ projectDir, model, promptFile, outFile }), { cwd: CODEX_LAUNCH_DIR, timeoutMs });
  if (!r.ok) {
    const detail = (r.stderr || r.stdout || r.error?.message || "").trim();
    throw new Error(`codex exec が ${r.status} で終わった（exit ${r.exit}）\n${detail}`);
  }
  let size = 0;
  try {
    size = statSync(outFile).size;
  } catch {}
  if (size === 0) throw new Error(`codex の返答が空（${outFile}）\n${(r.stderr || "").trim()}`);
  return { outFile, promptFile, model, duration_ms: r.duration_ms };
}
