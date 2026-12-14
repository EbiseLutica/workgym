import { rmSync } from "node:fs";
import { join } from "node:path";
import { isInside } from "./paths.mjs";

/**
 * メインエージェントが Write ツールで書いて CLI に渡した入力ファイルを、記録が済んだ後に消す。
 * 残しておくと、次に同じパスへ書こうとして失敗したとき（Write ツールは読んでいない既存のファイルを上書きできない）、
 * 前回の内容をそのまま記録してしまうため。
 * 消すのはプロジェクトの .tasque/tmp の中のファイルだけ。人間が用意したファイルを渡された場合は残す。
 * 相対パスは CLI と同じくプロセスの cwd から解決する。
 */
export function discardInputFile(projectDir, file) {
  if (!isInside(join(projectDir, ".tasque", "tmp"), file, { base: process.cwd() })) return;
  rmSync(file, { force: true });
}
