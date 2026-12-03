/**
 * テキストをインラインコードにする。中身のどのバッククォートの連続よりも長い区切りを使う。
 */
export function inlineCode(text) {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((m) => m.length));
  const fence = "`".repeat(longest + 1);
  return longest > 0 ? `${fence} ${text} ${fence}` : `${fence}${text}${fence}`;
}
