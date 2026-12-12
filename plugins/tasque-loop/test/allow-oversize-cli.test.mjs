import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { approvePlan, runPaths } from "../scripts/lib/run.mjs";
import { approvableProject, decidedPlan } from "./helpers.mjs";

const CLI = fileURLToPath(new URL("../scripts/allow-oversize.mjs", import.meta.url));

async function project() {
  const repo = await approvableProject();
  const { CLAUDE_PROJECT_DIR, ...env } = process.env;
  const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: repo.dir, env, encoding: "utf8" });
  const file = join(repo.dir, ".tasque", "plan.draft.oversize.json");
  return { ...repo, run, file };
}

test("人間の言葉をファイルから原文のまま、run と一緒に記録する", async () => {
  const { dir, run, file } = await project();
  const text = "分けずに進めて $(echo pwned) `x`";
  writeFileSync(join(dir, "answer.txt"), `${text}\n`);
  const r = run("--run", "2026-11-25-a1b2", "--text-file", "answer.txt");
  assert.equal(r.status, 0, r.stderr);
  const entry = JSON.parse(readFileSync(file, "utf8"));
  assert.deepEqual([entry.run, entry.text], ["2026-11-25-a1b2", text]);
});

test("引数が足りなければ exit 2、run が不正か言葉が空なら exit 1 で、何も記録しない", async () => {
  const { dir, run, file } = await project();
  writeFileSync(join(dir, "answer.txt"), "進めて");
  writeFileSync(join(dir, "empty.txt"), "\n");
  assert.equal(run("--text-file", "answer.txt").status, 2);
  assert.equal(run("--run", "../x", "--text-file", "answer.txt").status, 1);
  assert.equal(run("--run", "r1", "--text-file", "empty.txt").status, 1);
  assert.equal(existsSync(file), false);
});

test("承認すると、同じ run の記録はランのディレクトリに移る", async () => {
  const { dir, run, file } = await project();
  const plan = decidedPlan();
  writeFileSync(join(dir, "answer.txt"), "進めて");
  assert.equal(run("--run", plan.run, "--text-file", "answer.txt").status, 0);
  approvePlan(dir, plan);
  assert.equal(existsSync(file), false);
  assert.equal(JSON.parse(readFileSync(runPaths(dir, plan.run).oversize, "utf8")).text, "進めて");
});
