import { test } from "node:test";
import assert from "node:assert";
import {
  activateTab, canSplit, dropTab, equalize, findPane, fitHeights, minPaneSize, moveTab, paneOfTab, panes, parseLayout,
  reconcileLayout, removeTab, resizeBoundary, singlePane, splitPane, type Layout,
} from "./pane-layout.ts";

const S = { width: 1512, height: 982 };
const ratiosOf = (l: Layout) => (l.root.kind === "split" ? l.root.ratios : []);
const sidOf = (l: Layout) => (l.root.kind === "split" ? l.root.id : "");

test("최소 크기: 1512x982에서 폭 1200 칸은 좌우로 나뉘고 600 칸은 안 나뉜다", () => {
  assert.deepStrictEqual(minPaneSize(S), { width: 320, height: 200 });
  assert.deepStrictEqual(minPaneSize({ width: 2560, height: 1440 }), { width: 427, height: 288 });
  assert.equal(canSplit({ width: 1200, height: 800 }, "row", S), true);
  assert.equal(canSplit({ width: 600, height: 800 }, "row", S), false);
  assert.equal(canSplit({ width: 640, height: 800 }, "row", S), true);
  assert.equal(canSplit({ width: 1200, height: 399 }, "column", S), false);
  assert.equal(canSplit({ width: 1200, height: 400 }, "column", S), true);
});

test("나누기: 탭이 새 칸으로 가고 초점이 옮겨 가며, 탭 하나뿐인 칸은 안 나뉜다", () => {
  const l = splitPane(singlePane(["a", "b", "c"]), "p1", "b", "row");
  assert.equal(l.root.kind, "split");
  assert.deepStrictEqual(panes(l.root).map((p) => p.tabs), [["a", "c"], ["b"]]);
  assert.equal(paneOfTab(l, "b")?.id, l.focus);
  assert.deepStrictEqual(splitPane(singlePane(["a"]), "p1", "a", "row"), singlePane(["a"]));
  const l3 = splitPane(l, "p1", "c", "column");
  assert.equal(panes(l3.root).length, 3);
  assert.equal(new Set(panes(l3.root).map((p) => p.id)).size, 3);
});

test("옮기기: 다른 칸으로, 같은 칸 안 순서, 원래 칸이 비면 소멸", () => {
  const l = splitPane(singlePane(["a", "b", "c"]), "p1", "b", "row");
  const m = moveTab(l, "c", "p2", 0);
  assert.deepStrictEqual(paneOfTab(m, "c")?.tabs, ["c", "b"]);
  assert.deepStrictEqual(findPane(m, "p1")?.tabs, ["a"]);
  const gone = moveTab(m, "a", "p2");
  assert.equal(gone.root.kind, "pane");
  assert.deepStrictEqual(panes(gone.root)[0].tabs, ["c", "b", "a"]);
  assert.equal(gone.focus, "p2");
  const reorder = moveTab(l, "a", "p1", 1);
  assert.deepStrictEqual(findPane(reorder, "p1")?.tabs, ["c", "a"]);
});

test("마지막 탭 닫기: 칸 소멸, 자식 하나 남은 가지 접기, 마지막 칸은 0탭으로 남는다", () => {
  let l = splitPane(singlePane(["a", "b", "c"]), "p1", "b", "row");
  l = splitPane(l, "p1", "c", "column");
  assert.equal(panes(l.root).length, 3);
  l = removeTab(l, "c");
  assert.equal(panes(l.root).length, 2);
  assert.equal(l.root.kind === "split" && l.root.dir, "row");
  l = removeTab(l, "b");
  assert.equal(l.root.kind, "pane");
  assert.equal(l.focus, "p1");
  l = removeTab(l, "a");
  assert.deepStrictEqual(l.root, { kind: "pane", id: "p1", tabs: [], active: null });
});

test("비율 조정: 합 유지, 최소에서 멈춤, 불가능하면 그대로, 균등 복귀", () => {
  const l = splitPane(singlePane(["a", "b"]), "p1", "b", "row");
  const sid = sidOf(l);
  const r = resizeBoundary(l, sid, 0, 0.7, 0.2);
  assert.ok(Math.abs(ratiosOf(r)[0] - 0.7) < 1e-9 && Math.abs(ratiosOf(r)[1] - 0.3) < 1e-9);
  assert.equal(ratiosOf(resizeBoundary(l, sid, 0, 0.01, 0.2))[0], 0.2);
  assert.ok(Math.abs(ratiosOf(resizeBoundary(l, sid, 0, 5, 0.2))[1] - 0.2) < 1e-9);
  assert.strictEqual(resizeBoundary(l, sid, 0, 0.5, 0.6), l);
  assert.deepStrictEqual(ratiosOf(equalize(r, sid)), [0.5, 0.5]);
});

test("읽기: 왕복이 같고, 깨진 값은 undefined이며, 비율은 정규화된다", () => {
  const l = splitPane(singlePane(["a", "b"]), "p1", "b", "row");
  assert.deepStrictEqual(parseLayout(JSON.parse(JSON.stringify(l))), l);
  assert.equal(parseLayout(null), undefined);
  assert.equal(parseLayout({ root: { kind: "split", id: "s1", dir: "row", children: [], ratios: [] }, focus: "p1" }), undefined);
  assert.equal(parseLayout({ root: { kind: "pane", id: "p1", tabs: [1], active: null }, focus: "p1" }), undefined);
  const pane = (id: string, t: string) => ({ kind: "pane", id, tabs: [t] });
  const dupId = { root: { kind: "split", id: "s1", dir: "row", children: [pane("p1", "a"), pane("p1", "b")], ratios: [1, 1] }, focus: "p1" };
  assert.equal(parseLayout(dupId), undefined);
  const n = parseLayout({ root: { kind: "split", id: "s1", dir: "row", children: [pane("p1", "a"), pane("p2", "b")], ratios: [1, 3] }, focus: "zz" });
  assert.deepStrictEqual(n && ratiosOf(n), [0.25, 0.75]);
  assert.equal(n?.focus, "p1");
});

test("맞추기: 없는 id 버림, 중복은 첫 칸만, 빠진 탭은 초점 칸 끝, 배치 없으면 한 칸", () => {
  assert.deepStrictEqual(reconcileLayout(undefined, ["x", "y"]), singlePane(["x", "y"]));
  const l = splitPane(singlePane(["a", "b", "c"]), "p1", "b", "row");
  const r = reconcileLayout(l, ["a", "b", "d", "e"]);
  assert.deepStrictEqual(findPane(r, "p1")?.tabs, ["a"]);
  assert.deepStrictEqual(findPane(r, "p2")?.tabs, ["b", "d", "e"]);
  assert.equal(reconcileLayout(l, ["a", "c"]).root.kind, "pane");
  assert.equal(activateTab(l, "a").focus, "p1");
  const dup = parseLayout({
    root: { kind: "split", id: "s1", dir: "row", ratios: [1, 1], children: [{ kind: "pane", id: "p1", tabs: ["a", "b"] }, { kind: "pane", id: "p2", tabs: ["b"] }] },
    focus: "p2",
  });
  const d = reconcileLayout(dup, ["a", "b"]);
  assert.equal(d.root.kind, "pane");
  assert.deepStrictEqual(panes(d.root)[0].tabs, ["a", "b"]);
});

test("끌어 놓기: 다른 칸 가장자리에 놓으면 새 칸이 생기고 원래 칸이 비면 사라진다", () => {
  const two = splitPane(singlePane(["a", "b", "c"]), "p1", "c", "row"); // p1[a,b] p2[c]
  const l = dropTab(two, "p1", "c", "column", true); // c를 p1 위로
  assert.deepStrictEqual(panes(l.root).map((p) => p.tabs), [["c"], ["a", "b"]]);
  assert.equal(panes(l.root).length, 2);
  const l2 = dropTab(two, "p1", "a", "row", false); // 같은 칸 가장자리
  assert.deepStrictEqual(panes(l2.root).map((p) => p.tabs), [["b"], ["a"], ["c"]]);
  assert.deepStrictEqual(dropTab(two, "p2", "c", "row"), two); // 탭 하나뿐인 칸 자신
});

test("최소 높이: 실측 탭 줄 48 + 입력칸 150 x 2 = 348, 실측 없으면 200, 695 칸은 안 나뉘고 696 칸은 나뉜다", () => {
  const m = { tab: 48, input: 150 };
  assert.equal(minPaneSize(S, m).height, 348);
  assert.equal(minPaneSize(S).height, 200);
  assert.equal(canSplit({ width: 1200, height: 695 }, "column", S, m), false);
  assert.equal(canSplit({ width: 1200, height: 696 }, "column", S, m), true);
});

test("저장된 배치 교정: 900 px [0.4,0.2,0.4]는 최소 250이면 모두 250 이상, 350이면 균등 세 칸", () => {
  const mk = (): Layout => ({
    root: {
      kind: "split", id: "s1", dir: "column", ratios: [0.4, 0.2, 0.4],
      children: ["p1", "p2", "p3"].map((id) => ({ kind: "pane" as const, id, tabs: [id], active: id })),
    },
    focus: "p1",
  });
  const a = fitHeights(mk(), 900, 250);
  const ra = ratiosOf(a);
  assert.ok(ra.every((r) => r * 900 >= 250 - 1e-6), String(ra));
  assert.ok(Math.abs(ra.reduce((x, y) => x + y, 0) - 1) < 1e-9);
  const b = fitHeights(mk(), 900, 350);
  assert.equal(panes(b.root).length, 3);
  assert.ok(ratiosOf(b).every((r) => Math.abs(r - 1 / 3) < 1e-9));
  const l = mk();
  assert.strictEqual(fitHeights(l, 900, 100), l);
  assert.strictEqual(fitHeights(b, 900, 350), b); // 이미 균등이면 다시 안 고친다(무한 갱신 방지)
});
