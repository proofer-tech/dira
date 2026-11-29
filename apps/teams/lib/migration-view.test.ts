import { test } from "node:test";
import assert from "node:assert/strict";
import { layoutRows, mmss, needsOverlay, overlayShown, waitExpired, type MigrationRow, type MigrationState } from "./migration-view.ts";

const row = (state: MigrationState, extra: Partial<MigrationRow> = {}): MigrationRow => ({
  key: "a", name: "a", root: "/x", state, item: "", desc: "", desc_en: "", sessions: 0, waited_s: 0,
  error: "", log: "", backup: "", ...extra,
});

test("진행 행이 있으면 덮고, 완료 - 건너뜀뿐이면 안 덮는다", () => {
  assert.equal(needsOverlay([row("완료"), row("진행")]), true);
  for (const s of ["대기", "세션 대기", "실패"] as const) assert.equal(needsOverlay([row(s)]), true);
  assert.equal(needsOverlay([row("완료"), row("건너뜀")]), false);
  assert.equal(needsOverlay(undefined), false);
});

test("모두 끝나면 1초 뒤 걷힌다", () => {
  const done = [row("완료")];
  assert.equal(overlayShown(done, 1000, 1999), true);
  assert.equal(overlayShown(done, 1000, 2000), false);
  assert.equal(overlayShown(done, null, 0), false);
  assert.equal(overlayShown([row("진행")], null, 0), true);
});

test("세션 대기 20분 넘으면 버튼 조건", () => {
  assert.equal(waitExpired(row("세션 대기", { waited_s: 1199 })), false);
  assert.equal(waitExpired(row("세션 대기", { waited_s: 1200 })), true);
  assert.equal(waitExpired(row("진행", { waited_s: 9999 })), false);
  assert.equal(mmss(65), "01:05");
});

test("완료 12줄 뒤 진행 1줄이면 보이는 줄은 진행 하나이고 접힌 수는 12다", () => {
  const rows = [...Array.from({ length: 12 }, (_, i) => row("완료", { key: `d${i}` })), row("진행", { key: "p" })];
  const l = layoutRows(rows);
  assert.deepEqual(l.visible.map((r) => r.key), ["p"]);
  assert.equal(l.done.length, 12);
});

test("실패 - 진행 - 대기 순이고 상태마다 machine이 먼저다", () => {
  const rows = [
    row("대기", { key: "w1" }), row("대기", { key: "machine" }),
    row("진행", { key: "p1" }), row("진행", { key: "machine" }),
    row("실패", { key: "f1" }), row("실패", { key: "machine" }),
    row("건너뜀", { key: "s" }),
  ];
  const l = layoutRows(rows);
  assert.deepEqual(l.visible.map((r) => `${r.state}:${r.key}`), [
    "실패:machine", "실패:f1", "진행:machine", "진행:p1", "대기:machine", "대기:w1",
  ]);
  assert.equal(l.skipped.length, 1);
});
