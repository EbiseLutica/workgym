import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePlanReviewerReport, parseReviewerReport, ReportError } from "../scripts/lib/report.mjs";

test("reviewer: 指摘の行を読む。問題に | があってもよく、重大度は小文字に揃える", () => {
  const r = parseReviewerReport(
    ["Major | src/a.ts:3 | a | b のどちらか | 片方にする", "minor | src/b.ts:1 | テスト未カバー: x | テストを足す"].join("\n"),
  );
  assert.deepEqual(r.findings, [
    { severity: "major", location: "src/a.ts:3", problem: "a | b のどちらか", fix: "片方にする" },
    { severity: "minor", location: "src/b.ts:1", problem: "テスト未カバー: x", fix: "テストを足す" },
  ]);
  assert.deepEqual([r.unread, r.ignored], [[], []]);
});

test("reviewer: 箇条書き・表の両端の |・コードフェンス・見出しの行を扱える", () => {
  const r = parseReviewerReport(
    ["## 指摘", "```", "- blocker | src/a.ts:3 | p | f", "| major | src/b.ts:4 | p2 | f2 |", "| 重大度 | 場所 | 問題 | 修正案 |", "```"].join(
      "\n",
    ),
  );
  assert.deepEqual(
    r.findings.map((f) => [f.severity, f.location]),
    [
      ["blocker", "src/a.ts:3"],
      ["major", "src/b.ts:4"],
    ],
  );
  assert.deepEqual(r.ignored, ["## 指摘", "| 重大度 | 場所 | 問題 | 修正案 |"]);
});

test("reviewer: 「指摘なし」と未読の行", () => {
  const r = parseReviewerReport("指摘なし。\n未読: `src/big.ts`\n未読：src/c.ts");
  assert.deepEqual(r.findings, []);
  assert.deepEqual(r.unread, ["src/big.ts", "src/c.ts"]);
});

test("reviewer: 途中で切れた報告・列の足りない行・指摘なしとの混在は例外", () => {
  for (const text of ["", "読んでいます…", "未読: a.ts", "major | src/a.ts:1 | p", "指摘なし\nmajor | a | p | f"]) {
    assert.throws(() => parseReviewerReport(text), ReportError, text);
  }
});

test("plan-reviewer: 指摘と uncertain の候補を読む", () => {
  const r = parsePlanReviewerReport(
    ["major | テスト | test/a.test.ts:12 | p | f", "uncertain | T2 | 空文字のときは | どうする"].join("\n"),
  );
  assert.deepEqual(r.findings, [{ perspective: "テスト", severity: "major", location: "test/a.test.ts:12", problem: "p", fix: "f" }]);
  assert.deepEqual(r.uncertain, [{ task: "T2", q: "空文字のときは | どうする" }]);
});

test("plan-reviewer: uncertain の候補だけでも完了した報告とみなし、観点の誤りは例外", () => {
  assert.deepEqual(parsePlanReviewerReport("uncertain | T1 | q").findings, []);
  assert.throws(() => parsePlanReviewerReport("major | 正確性 | T1 | p | f"), /観点/);
  assert.throws(() => parsePlanReviewerReport("uncertain | T1"), /列が足りない/);
});
