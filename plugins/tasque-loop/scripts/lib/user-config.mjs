import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const USER_CONFIG_FILE = "tasque-loop.json";

export const REVIEWER_MODES = ["claude", "codex"];

/**
 * codex モードでの、エージェントのモデルの枠ごとの既定のモデル。heavy は opus の枠、light は sonnet の枠。
 */
export const DEFAULT_CODEX_MODELS = { heavy: "gpt-6.2-sol", light: "gpt-6-luna" };

export const CODEX_TIERS = Object.keys(DEFAULT_CODEX_MODELS);

const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * ユーザー設定のパス。CLAUDE_CONFIG_DIR があればその下、なければ ~/.claude の下。
 */
export function userConfigPath(env = process.env) {
  return join(env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), USER_CONFIG_FILE);
}

/**
 * ユーザー単位の設定（マシンやアカウントに依存するもの）を読む。プロジェクトの tasque.config.json とは別で、コミットしない。
 * いまはレビュワーの設定だけを持つ。
 * - reviewer.mode: "claude"（既定。エージェント定義のモデルを使う）か "codex"（ローカルの codex CLI でレビューする）
 * - reviewer.codex_models: codex モードで使うモデル。{ heavy, light } のどちらも省略でき、省略した枠は既定のモデル
 * 返す値は { reviewer: { mode, codex_models: { heavy, light } } } にそろえる。形式が不正なら例外。
 */
export function loadUserConfig(env = process.env) {
  const file = userConfigPath(env);
  let user = {};
  if (existsSync(file)) {
    try {
      user = JSON.parse(readFileSync(file, "utf8"));
    } catch (e) {
      throw new Error(`${file} が JSON として読めない: ${e.message}`);
    }
  }
  return { reviewer: reviewerConfig(user, file) };
}

function reviewerConfig(user, file) {
  const r = user?.reviewer ?? {};
  if (typeof r !== "object" || Array.isArray(r)) throw new Error(`${file}: reviewer はオブジェクトにする`);
  const mode = r.mode ?? "claude";
  if (!REVIEWER_MODES.includes(mode)) throw new Error(`${file}: reviewer.mode は ${REVIEWER_MODES.join(" か ")} にする`);
  const models = r.codex_models ?? {};
  if (typeof models !== "object" || Array.isArray(models)) throw new Error(`${file}: reviewer.codex_models はオブジェクトにする`);
  for (const key of Object.keys(models)) {
    if (!CODEX_TIERS.includes(key)) throw new Error(`${file}: reviewer.codex_models に ${key} は置けない（${CODEX_TIERS.join("・")}）`);
    if (typeof models[key] !== "string" || !MODEL_NAME.test(models[key])) {
      throw new Error(`${file}: reviewer.codex_models.${key} はモデル名の文字列にする`);
    }
  }
  return { mode, codex_models: { ...DEFAULT_CODEX_MODELS, ...models } };
}
