import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { absolutize, canonicalPathError } from "./paths.mjs";

export const CONFIG_FILE = "tasque.config.json";

/**
 * プロジェクト設定の既定値。プロジェクトルートの tasque.config.json で上書きする。
 * - test_cmd: プロジェクト全体のテストを走らせるコマンド。文字列か { cmd, cwd }（cwd はプロジェクト相対）。
 *   null なら全体テストは走らせない
 * - diff_exclude: 記録する diff 量の計算から外すパス（lockfile、生成物など）。スコープ照合からは外さない
 * - command_timeout_sec: 受け入れコマンドや全体テスト1本あたりのタイムアウト
 * - read_outside: tasque-loop のエージェントにも読み取りを許す、プロジェクト外のディレクトリ（モノレポの隣のパッケージなど）。
 *   プロジェクトからの相対パスか絶対パス。書き込みは許さない
 */
export const DEFAULTS = {
  test_cmd: null,
  diff_exclude: [],
  command_timeout_sec: 600,
  read_outside: [],
};

export function loadConfig(projectDir) {
  const file = join(projectDir, CONFIG_FILE);
  if (!existsSync(file)) return structuredClone(DEFAULTS);
  const user = JSON.parse(readFileSync(file, "utf8"));
  const config = { ...DEFAULTS, ...user };
  testCommand(config);
  readOutsideRoots(config, projectDir);
  return config;
}

/**
 * 設定の read_outside を絶対パスの配列にする。相対パスはプロジェクトから解決する。形式が不正なら例外。
 */
export function readOutsideRoots(config, projectDir) {
  const roots = config.read_outside ?? [];
  if (!Array.isArray(roots) || !roots.every((r) => typeof r === "string" && r.trim() !== "")) {
    throw new Error(`${CONFIG_FILE}: read_outside は空でない文字列（ディレクトリのパス）の配列にする`);
  }
  return roots.map((r) => absolutize(r, projectDir));
}

/**
 * 設定の test_cmd を { cmd, cwd } にそろえて返す。未設定なら null。cwd はプロジェクト相対で、省略時は "."。
 * 形式が不正なら例外。
 */
export function testCommand(config) {
  const t = config.test_cmd;
  if (t === null || t === undefined) return null;
  if (typeof t === "string" && t.trim() !== "") return { cmd: t, cwd: "." };
  if (typeof t === "object" && typeof t.cmd === "string" && t.cmd.trim() !== "") {
    if (t.cwd === undefined) return { cmd: t.cmd, cwd: "." };
    const msg = typeof t.cwd === "string" ? canonicalPathError(t.cwd, { glob: false }) : "文字列が必要";
    if (msg) throw new Error(`${CONFIG_FILE}: test_cmd.cwd ${t.cwd}: ${msg}`);
    return { cmd: t.cmd, cwd: t.cwd };
  }
  throw new Error(`${CONFIG_FILE}: test_cmd は文字列か { "cmd": ..., "cwd": ... } にする`);
}
