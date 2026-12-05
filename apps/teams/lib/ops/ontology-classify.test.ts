/** §P612 결정 3-4: 분류 티켓 판정(순수) - 본문 - 발행 op(임시 큐 루트로 두 번 불러 한 장). */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { classifyTicketBody, publishOntologyClassifyOp, shouldPublishClassify, targetNotesOf } from "./ontology.ts";

const dira = [{ rel: "_ontology/SCHEMA.md", isDir: false }, { rel: "objects/a/x.md", isDir: false }, { rel: "z.md", isDir: false }];
type T = Parameters<typeof shouldPublishClassify>[0]["tickets"][number];
const tk = (fixes: string, state: "open" | "done", body = "", mtime = 0): T =>
  ({ fm: { fixes }, state, body, mtime }) as unknown as T;
const base = { uncategorized: ["z.md"], tickets: [] as T[], tree: dira };

test("판정 - 미분류 0장이면 거짓", () => assert.equal(shouldPublishClassify({ ...base, uncategorized: [] }), false));
test("판정 - 열린 분류 티켓이 있으면 거짓", () =>
  assert.equal(shouldPublishClassify({ ...base, tickets: [tk("ontology-classify", "open")] }), false));
test("판정 - 열린 ontology-migration 티켓이 있으면 거짓", () =>
  assert.equal(shouldPublishClassify({ ...base, tickets: [tk("ontology-migration", "open")] }), false));
test("판정 - 최근 닫힌 분류 티켓이 지금 목록을 다 담으면 거짓, 새 노트가 있으면 참", () => {
  const old = tk("ontology-classify", "done", "## 대상 노트\n\n- `z.md`\n\n## Done when\n", 5);
  const older = tk("ontology-classify", "done", "## 대상 노트\n\n- `q.md`\n", 1);
  assert.equal(shouldPublishClassify({ ...base, tickets: [older, old] }), false);
  assert.equal(shouldPublishClassify({ ...base, uncategorized: ["z.md", "w.md"], tickets: [older, old] }), true);
});
test("판정 - 닫힌 티켓이 없으면 참, dira 형식이 아니면 거짓", () => {
  assert.equal(shouldPublishClassify(base), true);
  assert.equal(shouldPublishClassify({ ...base, tree: [{ rel: "z.md", isDir: false }] }), false);
});

test("본문 - 대상 노트 줄과 표 형식 문장", () => {
  const body = classifyTicketBody(["a/b.md", "z.md"]);
  assert.deepEqual(targetNotesOf(body), ["a/b.md", "z.md"]);
  assert.match(body, /첫 칸이 분류 이름, 둘째 칸이 백틱으로 감싼 경로/);
  assert.match(body, /`\/`로 끝나면 그 폴더 아래를 재귀/);
  assert.match(body, /사람이 고친 행은 덮어쓰지 않는다/);
});

test("발행 - 두 번 불러도 큐에 분류 티켓은 한 장이다", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "classify-"));
  mkdirSync(path.join(root, "tickets"));
  process.env.DIRA_ANALYTICS = "0";
  process.env.DIRA_DISPATCH_PY = "/usr/bin/true";
  const c = { project: { root }, config: { inProgress: ".wip", done: ".done" }, locale: "ko" } as never;
  const r1 = await publishOntologyClassifyOp(c, dira, ["z.md"]);
  const r2 = await publishOntologyClassifyOp(c, dira, ["z.md"]);
  assert.equal(r1?.ok, true);
  assert.equal(r2, null);
  const files = readdirSync(path.join(root, "tickets"));
  assert.equal(files.length, 1);
  const text = readFileSync(path.join(root, "tickets", files[0]), "utf8");
  assert.match(text, /kind: work\npersona: archive-manager\nfixes: ontology-classify\n---/);
  assert.match(text, /title: 온톨로지 분류 - 미분류 1장/);
});
