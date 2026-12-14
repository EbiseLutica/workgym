/**
 * 渡された入力（エージェントの報告、メインエージェントの決定）の誤りや、記録済みのためにできなかったことを表す例外。
 * CLI はこれを exit 1（直してやり直すか、理由を見て判断する）にし、ほかの例外（状態の異常）は exit 2 にする。
 */
export class InputError extends Error {}

/**
 * CLI の終わり方を例外の種類で決める。InputError なら exit 1、ほかは exit 2。
 */
export function exitWith(e) {
  console.error(e.message);
  process.exit(e instanceof InputError ? 1 : 2);
}
