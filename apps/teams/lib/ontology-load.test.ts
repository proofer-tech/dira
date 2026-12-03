import { test } from "node:test";
import assert from "node:assert/strict";
import { readMany } from "./ontology-load.ts";

const rels = Array.from({ length: 50 }, (_, i) => `f${i}.md`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("동시에 열린 읽기가 16을 넘지 않는다", async () => {
  let open = 0;
  let peak = 0;
  const { read } = await readMany(rels, async (r) => {
    peak = Math.max(peak, ++open);
    await sleep(5);
    open--;
    return r;
  });
  assert.equal(peak, 16);
  assert.equal(read, 50);
});

test("2초 넘는 읽기는 빈 본문이다", async () => {
  const { texts, read } = await readMany(["a", "b"], async (r) => (r === "a" ? (await sleep(200), "A") : "B"), { perFileMs: 50 });
  assert.equal(texts.get("a"), "");
  assert.equal(texts.get("b"), "B");
  assert.equal(read, 1);
});

test("예산을 넘기면 남은 파일을 안 읽고 반환한다", async () => {
  const started: string[] = [];
  const { read, total, texts } = await readMany(
    rels,
    async (r) => {
      started.push(r);
      await sleep(30);
      return r;
    },
    { concurrency: 2, budgetMs: 100 },
  );
  assert.ok(started.length < 50 && started.length >= 2);
  assert.equal(read, started.length);
  assert.equal(total, 50);
  assert.equal(texts.get("f49.md"), "");
});
