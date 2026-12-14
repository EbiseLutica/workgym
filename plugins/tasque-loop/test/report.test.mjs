import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePlanReviewerReport, parseReviewerReport, ReportError } from "../scripts/lib/report.mjs";

const done = (...lines) => [...lines, "以上"].join("\n");

test("reviewer: 指摘の行を読む。問題に | があってもよく、重大度は小文字に揃える", () => {
  const r = parseReviewerReport(done("Major | src/a.ts:3 | a | b のどちらか | 片方にする", "minor | src/b.ts:1 | テスト未カバー: x | テストを足す"));
  assert.deepEqual(r.findings, [
    { severity: "major", location: "src/a.ts:3", problem: "a | b のどちらか", fix: "片方にする" },
    { severity: "minor", location: "src/b.ts:1", problem: "テスト未カバー: x", fix: "テストを足す" },
  ]);
  assert.deepEqual([r.unread, r.ignored], [[], []]);
});

test("reviewer: 箇条書き・番号・強調・表の両端の |・コードフェンス・見出しの行を扱える", () => {
  const r = parseReviewerReport(
    done(
      "## 指摘",
      "```",
      "- blocker | src/a.ts:3 | p | f",
      "| major | src/b.ts:4 | p2 | f2 |",
      "| 重大度 | 場所 | 問題 | 修正案 |",
      "|---|---|---|---|",
      "1. **minor** | src/c.ts:5 | p3 | f3",
      "2) `nit` | src/d.ts:6 | p4 | f4",
      "```",
    ),
  );
  assert.deepEqual(
    r.findings.map((f) => [f.severity, f.location]),
    [
      ["blocker", "src/a.ts:3"],
      ["major", "src/b.ts:4"],
      ["minor", "src/c.ts:5"],
      ["nit", "src/d.ts:6"],
    ],
  );
  assert.deepEqual(r.ignored, ["## 指摘", "| 重大度 | 場所 | 問題 | 修正案 |", "|---|---|---|---|"]);
});

test("reviewer: 「指摘なし」と未読の行。「未読: なし」は未読にしない", () => {
  const r = parseReviewerReport(done("指摘なし。", "未読: `src/big.ts`", "未読：src/c.ts", "未読: なし"));
  assert.deepEqual(r.findings, []);
  assert.deepEqual(r.unread, ["src/big.ts", "src/c.ts"]);
});

test("reviewer: 途中で切れた報告・列の足りない行・空の列・指摘なしとの混在は例外", () => {
  for (const text of [
    "",
    "読んでいます…",
    "未読: a.ts\n以上",
    "major | src/a.ts:1 | p\n以上",
    "major | src/a.ts:1 |  | f\n以上",
    "指摘なし\nmajor | a | p | f\n以上",
    "major | a | p | f",
    "指摘なし",
  ]) {
    assert.throws(() => parseReviewerReport(text), ReportError, text);
  }
});

test("reviewer: 指摘の行に見えるのに形が崩れた行があれば、ほかに正しい行があっても例外", () => {
  for (const bad of ["blocker: src/a.ts:1 で落ちる", "- **blocker** src/a.ts:1 p f", "Major — src/a.ts:1 | p"]) {
    assert.throws(() => parseReviewerReport(done("minor | src/b.ts:1 | p | f", bad)), /形が崩れている/, bad);
  }
});

test("plan-reviewer: 指摘と uncertain の候補を読む", () => {
  const r = parsePlanReviewerReport(done("major | テスト | test/a.test.ts:12 | p | f", "uncertain | T2 | 空文字のときは | どうする"));
  assert.deepEqual(r.findings, [{ perspective: "テスト", severity: "major", location: "test/a.test.ts:12", problem: "p", fix: "f" }]);
  assert.deepEqual(r.uncertain, [{ task: "T2", q: "空文字のときは | どうする" }]);
});

test("plan-reviewer: uncertain の候補だけでも完了した報告とみなし、観点の誤りや崩れた行は例外", () => {
  assert.deepEqual(parsePlanReviewerReport(done("uncertain | T1 | q")).findings, []);
  assert.throws(() => parsePlanReviewerReport(done("major | 正確性 | T1 | p | f")), /観点/);
  assert.throws(() => parsePlanReviewerReport(done("uncertain | T1")), /列が足りない/);
  assert.throws(() => parsePlanReviewerReport(done("uncertain | T1 | q", "uncertain: T2 で迷う")), /形が崩れている/);
  assert.throws(() => parsePlanReviewerReport("uncertain | T1 | q"), /以上/);
});
