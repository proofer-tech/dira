// 그래프가 바뀐 첫 렌더에 옛 좌표 배열(길이 0)로 새 노드를 그리다 죽던 문제(2152353f)의 회귀 검증.
// DOM은 jsdom, .tsx 변환은 test-tsx-hooks.mjs가 맡는다.
import { strict as assert } from "node:assert";
import { register } from "node:module";
import test from "node:test";
// @ts-expect-error jsdom은 타입 선언이 없다(@types 안 깐다)
import { JSDOM } from "jsdom";

const dom = new JSDOM("<!doctype html><div id=root></div>", { pretendToBeVisual: true });
const g = globalThis as Record<string, unknown>;
for (const k of ["window", "document", "HTMLElement", "Node", "navigator"]) {
  Object.defineProperty(g, k, { value: (dom.window as unknown as Record<string, unknown>)[k === "window" ? "window" : k], configurable: true });
}
g.IS_REACT_ACT_ENVIRONMENT = true;
// 배치가 rAF로 프레임마다 나뉘어 돈다(P603) - 시험에서는 타이머로 갈음한다.
g.cancelAnimationFrame = (id: number) => clearTimeout(id);
g.requestAnimationFrame = (cb: (t: number) => void) => setTimeout(() => cb(performance.now()), 0) as unknown as number;
g.ResizeObserver = class { observe() {} disconnect() {} };
Object.defineProperty(dom.window.HTMLElement.prototype, "clientWidth", { value: 800 });
Object.defineProperty(dom.window.HTMLElement.prototype, "clientHeight", { value: 600 });
register("./test-tsx-hooks.mjs", import.meta.url);

test("노드 0개 그래프에서 노드 있는 그래프로 rerender해도 죽지 않고 새 노드를 그린다", async () => {
  const { createElement } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { act } = await import("react");
  const { OntologyMap } = await import("../components/ontology-map.tsx");
  const mk = (n: number) => ({
    flat: false,
    legend: { types: n ? [{ name: "x", meaning: "", count: n, order: 0 }] : [], relations: [], docs: 0, notes: 0, noteCategories: [], uncategorized: 0, mentions: 0 },
    nodes: Array.from({ length: n }, (_, id) => ({ id, kind: "object", type: "x", file: `n${id}.md`, label: `n${id}`, degree: 0 })),
    edges: n > 1 ? [{ source: 0, target: 1, kind: "relation", directed: true }] : [],
  });
  const el = (graph: unknown) => createElement(OntologyMap as never, { graph, projectId: "p", sidebarOff: false });
  const root = createRoot(dom.window.document.getElementById("root")!);
  const wait = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  await act(async () => root.render(el(mk(0))));
  await wait();
  await act(async () => root.render(el(mk(3))));
  await wait();
  assert.equal(dom.window.document.querySelectorAll("[data-node]").length, 3);
  await act(async () => root.unmount());
});

// P579-4: 분류 줄 - 끄기 - 카드. 노트 4장(분류 2개 + 미분류 1장 + 같은 분류 1장)을 직접 그래프로 만든다.
test("범례가 분류 줄 + 미분류 줄을 그리고, 줄 하나를 끄면 그 분류의 노드만 사라진다", async () => {
  const { createElement } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { act } = await import("react");
  const { OntologyMap } = await import("../components/ontology-map.tsx");
  const note = (id: number, category?: string) => ({ id, kind: "note", file: `n${id}.md`, label: `n${id}`, category, relationCount: 0 });
  const graph = {
    flat: false,
    legend: {
      types: [], relations: [], docs: 0, notes: 4, mentions: 0,
      noteCategories: [{ name: "옛 스펙", count: 2 }, { name: "브랜드", count: 1 }],
      uncategorized: 1,
    },
    nodes: [note(0, "옛 스펙"), note(1, "옛 스펙"), note(2, "브랜드"), note(3)],
    edges: [],
  };
  const D = dom.window.document;
  const root = createRoot(D.getElementById("root")!);
  const wait = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  await act(async () => root.render(createElement(OntologyMap as never, { graph, projectId: "p", sidebarOff: false })));
  await wait();
  const rows = () => [...D.querySelectorAll("[role=group] button")] as HTMLElement[];
  assert.deepEqual(rows().map((b) => b.textContent), ["옛 스펙2", "브랜드1", "ontology.map.legend.uncategorized1"]);
  assert.equal(D.querySelectorAll("[data-node]").length, 0); // 기본 전부 끔
  await act(async () => rows()[0].click());
  assert.equal(D.querySelectorAll("[data-node]").length, 2);
  const parent = D.querySelector("[aria-pressed=mixed]")!;
  assert.equal(parent.textContent, "ontology.map.legend.notes2/4");
  await act(async () => (rows()[2] as HTMLElement).click());
  assert.equal(D.querySelectorAll("[data-node]").length, 3);
  assert.equal(D.querySelectorAll("circle[stroke-dasharray], circle[style*=dasharray]").length >= 1, true); // 미분류는 점선
  await act(async () => root.unmount());
});
