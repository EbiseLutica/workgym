import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { allowOversize, decidePlannerStop, draftDigest, draftPaths, PLANNER } from "../scripts/lib/plan-check.mjs";

const example = () => readFileSync(new URL("../examples/plan.example.json", import.meta.url), "utf8");

const TESTS = ["test/config.test.ts", "test/cli.test.ts"];

function setup(draft, { tests = TESTS } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "tasque-plan-"));
  const paths = draftPaths(dir);
  mkdirSync(join(dir, "test"));
  for (const t of tests) writeFileSync(join(dir, t), "");
  if (draft !== undefined) {
    mkdirSync(paths.dir, { recursive: true });
    writeFileSync(paths.draft, draft);
  }
  const stop = (agent_id = "a1") => decidePlannerStop({ agent_type: PLANNER, agent_id }, { projectDir: dir });
  const status = () => JSON.parse(readFileSync(paths.check, "utf8"));
  const rewrite = (text) => writeFileSync(paths.draft, text);
  return { dir, stop, status, rewrite };
}

const invalid = () => {
  const plan = JSON.parse(example());
  plan.tasks[0].allow.push("test/**");
  return JSON.stringify(plan);
};

test("planner 以外は判定しない", () => {
  const { dir } = setup();
  assert.equal(decidePlannerStop({ agent_type: "tasque-loop:implementer", agent_id: "x" }, { projectDir: dir }), null);
});

test("妥当な下書きなら止めるのを許し、ok を記録する", () => {
  const { stop, status } = setup(example());
  assert.equal(stop(), null);
  assert.equal(status().ok, true);
});

test("下書きがない・JSON が壊れている・契約が不正なら差し戻す", () => {
  for (const draft of [undefined, "{ broken", invalid()]) {
    const { stop, status } = setup(draft);
    const r = stop();
    assert.equal(r?.decision, "block");
    assert.match(r.reason, /plan\.draft\.json/);
    assert.equal(status().ok, false);
  }
});

test("tests に挙げたテストファイルがなければ差し戻す", () => {
  const { stop, status } = setup(example(), { tests: ["test/config.test.ts"] });
  const r = stop();
  assert.equal(r?.decision, "block");
  assert.match(r.reason, /T2: テスト test\/cli\.test\.ts がない/);
  assert.equal(status().errors.length, 1);
});

test("差し戻し後に直せば止めるのを許す", () => {
  const { stop, status, rewrite } = setup(invalid());
  assert.equal(stop()?.decision, "block");
  rewrite(example());
  assert.equal(stop(), null);
  assert.deepEqual([status().ok, status().attempts], [true, 2]);
});

test("検査が通った後に同じ planner を再開したら、差し戻しの回数を数え直す", () => {
  const { stop, status, rewrite } = setup(invalid());
  stop();
  rewrite(example());
  stop();
  rewrite(invalid());
  assert.equal(stop()?.decision, "block");
  assert.equal(status().attempts, 1);
});

test("差し戻しは上限までで、超えたら gave_up を残して止めるのを許す", () => {
  const { stop, status } = setup(invalid());
  assert.equal(stop()?.decision, "block");
  assert.equal(stop()?.decision, "block");
  assert.equal(stop(), null);
  assert.deepEqual([status().ok, status().gave_up, status().attempts], [false, true, 3]);
});

test("agent_id がなくても例外にならず、回数は毎回数え直す", () => {
  const { dir, status } = setup(invalid());
  const stop = () => decidePlannerStop({ agent_type: PLANNER }, { projectDir: dir });
  assert.equal(stop()?.decision, "block");
  assert.equal(stop()?.decision, "block");
  assert.deepEqual([status().attempts, status().agent_id], [1, null]);
});

test("検査結果に下書きとテストのハッシュを残す。decision を埋めても変わらず、テストを書き換えると変わる", () => {
  const { dir, stop, status, rewrite } = setup(example());
  stop();
  const digest = status().digest;
  assert.match(digest, /^[0-9a-f]{64}$/);
  assert.equal(draftDigest(dir), digest);

  const plan = JSON.parse(example());
  plan.tasks[0].uncertain[0].decision = "既定値で動く";
  rewrite(JSON.stringify(plan));
  assert.equal(draftDigest(dir), digest);

  writeFileSync(join(dir, "test/cli.test.ts"), "changed");
  assert.notEqual(draftDigest(dir), digest);
});

test("別の planner 呼び出しでは回数を数え直す", () => {
  const { stop, status } = setup(invalid());
  stop("a1");
  stop("a1");
  assert.equal(stop("a2")?.decision, "block");
  assert.equal(status().attempts, 1);
});

// 例の契約の max_diff.lines の合計は 210 行。既定の pr.max_lines は 500 行
const lines = (n) => "x\n".repeat(n);

test("max_diff の合計とテストの行数が pr.max_lines を超えたら差し戻し、ちょうどなら通す", () => {
  const over = setup(example());
  writeFileSync(join(over.dir, "test/cli.test.ts"), lines(291));
  const r = over.stop();
  assert.equal(r?.decision, "block");
  assert.match(r.reason, /501 行（max_diff の合計 210 行＋受け入れテスト 291 行）/);
  assert.match(r.reason, /plan\.draft\.abort\.json/);

  const just = setup(example());
  writeFileSync(join(just.dir, "test/config.test.ts"), lines(200));
  writeFileSync(join(just.dir, "test/cli.test.ts"), "x\n".repeat(89) + "x");
  assert.equal(just.stop(), null);
});

test("規模の上限は tasque.config.json の pr.max_lines に従い、diff_exclude のテストは数えない", () => {
  const raised = setup(example());
  writeFileSync(join(raised.dir, "test/cli.test.ts"), lines(400));
  writeFileSync(join(raised.dir, "tasque.config.json"), JSON.stringify({ pr: { max_lines: 700 } }));
  assert.equal(raised.stop(), null);

  const excluded = setup(example());
  writeFileSync(join(excluded.dir, "test/cli.test.ts"), lines(400));
  writeFileSync(join(excluded.dir, "tasque.config.json"), JSON.stringify({ diff_exclude: ["test/cli.test.ts"] }));
  assert.equal(excluded.stop(), null);
});

test("同じ run で人間が上限超えを許していれば、規模は確かめない。別の run の記録は効かない", () => {
  const { dir, stop, status } = setup(example());
  writeFileSync(join(dir, "test/cli.test.ts"), lines(400));
  const run = JSON.parse(example()).run;

  allowOversize(dir, { run: "other-run", text: "このまま進めて" });
  assert.equal(stop()?.decision, "block");

  allowOversize(dir, { run, text: "このまま進めて" });
  assert.equal(stop(), null);
  assert.equal(status().ok, true);
});

test("中断の申し出があれば、下書きを検査せずに止めるのを許し、申し出を検査結果に移して消す", () => {
  const { dir, stop, status } = setup(undefined);
  const abort = { reason: "移行対象が多く、縮めると要件を満たせない", split: "T1: 読み込み、T2: 書き出し" };
  mkdirSync(join(dir, ".tasque"), { recursive: true });
  writeFileSync(draftPaths(dir).abort, JSON.stringify(abort));

  assert.equal(stop(), null);
  assert.deepEqual([status().ok, status().gave_up, status().aborted], [false, false, abort]);
  assert.equal(existsSync(draftPaths(dir).abort), false);

  // 申し出は1回で消えるので、次の終了では下書きを検査する
  assert.equal(stop()?.decision, "block");
  assert.equal(status().aborted, null);
});

test("中断の申し出の形が不正なら、消さずに差し戻す", () => {
  for (const body of ["{ broken", JSON.stringify({ reason: "多い" }), JSON.stringify({ reason: "多い", split: " " }), JSON.stringify({ reason: "a", split: "b", x: 1 })]) {
    const { dir, stop, status } = setup(example());
    mkdirSync(join(dir, ".tasque"), { recursive: true });
    writeFileSync(draftPaths(dir).abort, body);
    const r = stop();
    assert.equal(r?.decision, "block", body);
    assert.match(r.reason, /plan\.draft\.abort\.json/);
    assert.equal(status().aborted, null);
    assert.equal(existsSync(draftPaths(dir).abort), true);
  }
});

test("delete に git の管理下にないファイルがあれば差し戻す", () => {
  const plan = JSON.parse(example());
  plan.tasks[0].delete = ["src/old.ts"];
  const { dir, stop } = setup(JSON.stringify(plan));
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src", "old.ts"), "");
  const r = stop();
  assert.equal(r?.decision, "block");
  assert.match(r.reason, /delete の src\/old\.ts が git の管理下にない/);
});
