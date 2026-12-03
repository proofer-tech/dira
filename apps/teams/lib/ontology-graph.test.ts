import { test } from "node:test";
import assert from "node:assert";
import { buildOntologyGraph, layoutGraph, stepLayout, nextAlpha, DRAG_ALPHA } from "./ontology-graph.ts";

const SCHEMA = `## 객체 타입

| 이름 | 한 줄 뜻 | 정의 |
|---|---|---|
| 사람 | 일하는 사람이다 | [[사람]] |
| 도구 | 쓰는 [[물건]]이다 | [[도구]] |
| 티켓 | 인스턴스를 \`objects/\`에 안 세운다 | [[티켓]] |

## 관계 타입

| 이름 | 정의역 → 치역 |
|---|---|
| 쓴다 | 사람 → 도구 |
`;

const fm = (type: string, name: string, links = "", body = "") =>
  `---\ntype: ${type}\nname: ${name}\ndescription: ${name} 설명\n${links ? `links:\n${links}\n` : ""}---\n${body}\n`;

const files: Record<string, string> = {
  "_ontology/SCHEMA.md": SCHEMA,
  "_ontology/link-types/쓴다.md": "---\nname: 쓴다\n---\n# 쓴다\n\n사람이 도구를 쓴다.\n두 번째 줄.\n\n다음 문단.\n",
  "objects/사람/가나.md": fm("사람", "가나다", '  쓴다:\n    - "[[망치]]"', "본문 [[망치]] [[없는이름]] [[가나]] [[개요]] [[2026-01-01]]"),
  "objects/도구/망치.md": fm("도구", "망치", "", "본문 [[가나]]"),
  "object-views/개요.md": "여러 개를 모은다 [[가나]] [[망치]]\n",
  "action-log/2026-01-01.md": "- 10:00 새객체: [[가나]]\n",
  "benchmark/메모.md": "[[망치]]\n",
};
const tree = [
  ...["_ontology", "_ontology/link-types", "objects", "objects/사람", "objects/도구", "object-views", "action-log", "benchmark"].map((rel) => ({ rel, isDir: true })),
  ...Object.keys(files).map((rel) => ({ rel, isDir: false })),
];
const input = { tree, files: Object.entries(files).map(([rel, text]) => ({ rel, text })) };

test("dira 형식: 노드 종류와 간선 종류가 결정 2 표대로다", () => {
  const g = buildOntologyGraph(input);
  assert.equal(g.flat, false);
  const byFile = Object.fromEntries(g.nodes.map((n) => [n.file, n]));
  assert.equal(byFile["objects/사람/가나.md"].kind, "object");
  assert.equal(byFile["objects/사람/가나.md"].label, "가나다");
  assert.equal(byFile["objects/사람/가나.md"].type, "사람");
  assert.equal(byFile["object-views/개요.md"].kind, "doc");
  assert.equal(byFile["benchmark/메모.md"].kind, "note");
  assert.ok(!g.nodes.some((n) => n.file.startsWith("_ontology/") || n.file.startsWith("action-log/")));
  const id = (f: string) => byFile[f].id;
  const rel = g.edges.filter((e) => e.kind === "relation");
  assert.deepEqual(rel.map((e) => [e.source, e.target, e.relation, e.directed]), [[id("objects/사람/가나.md"), id("objects/도구/망치.md"), "쓴다", true]]);
  // 가나-망치: 관계가 있어 언급은 버려진다(양방향 언급도 하나로). 해석 불가 - 자기 링크 - action-log 대상은 없다.
  const mentions = g.edges.filter((e) => e.kind === "mention");
  assert.equal(mentions.filter((e) => [e.source, e.target].every((x) => x === id("objects/사람/가나.md") || x === id("objects/도구/망치.md"))).length, 0);
  assert.equal(mentions.length, 3); // 개요-가나, 개요-망치, 메모-망치
  assert.ok(mentions.every((e) => !e.directed));
  assert.equal(byFile["objects/사람/가나.md"].degree, 2);
  assert.equal(byFile["objects/사람/가나.md"].relationCount, 1);
});

test("범례는 SCHEMA 표와 link-type 첫 문단에서 오고 예약 폴더 이름이 없다", () => {
  const g = buildOntologyGraph(input);
  assert.deepEqual(g.legend.types, [
    { name: "사람", meaning: "일하는 사람이다", count: 1, order: 0 },
    { name: "도구", meaning: "쓰는 물건이다", count: 1, order: 1 }, // 인스턴스 0인 티켓은 범례에 없다 - 뜻의 [[ ]]-백틱도 벗겨진다
  ]);
  assert.deepEqual(g.legend.relations, [{ name: "쓴다", meaning: "사람이 도구를 쓴다. 두 번째 줄." }]);
  assert.equal(g.legend.docs, 1);
  assert.equal(g.legend.notes, 1);
  const shown = JSON.stringify([g.legend, g.nodes.map((n) => [n.label, n.type, n.description])]);
  for (const word of ["objects", "object-views", "_ontology", "action-log"]) assert.ok(!shown.includes(word), word);
});

test("dira 형식이 아니면 평평한 그래프다", () => {
  const g = buildOntologyGraph({
    tree: [{ rel: "a.md", isDir: false }, { rel: "d", isDir: true }, { rel: "d/b.md", isDir: false }],
    files: [{ rel: "a.md", text: "[[b]] [[a]]" }, { rel: "d/b.md", text: "[[a]]" }],
  });
  assert.equal(g.flat, true);
  assert.deepEqual(g.nodes.map((n) => n.kind), ["plain", "plain"]);
  assert.equal(g.edges.length, 1);
  assert.equal(g.edges[0].directed, false);
  assert.deepEqual(g.legend.types, []);
});

test("배치는 같은 시드면 같은 좌표이고 시드가 다르면 다르다", () => {
  const edges: [number, number][] = [[0, 1], [1, 2], [2, 0]];
  const a = layoutGraph(3, edges, { seed: 7 });
  assert.deepEqual(a, layoutGraph(3, edges, { seed: 7 }));
  assert.notDeepEqual(a, layoutGraph(3, edges, { seed: 8 }));
  assert.ok(a.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)));
});

test("300 노드 - 1000 간선 배치가 3초 안에 끝난다", () => {
  const edges: [number, number][] = [];
  let s = 1;
  while (edges.length < 1000) {
    s = (s * 1103515245 + 12345) % 2147483648;
    const a = s % 300;
    s = (s * 1103515245 + 12345) % 2147483648;
    const b = s % 300;
    if (a !== b) edges.push([a, b]);
  }
  // 병렬로 도는 다른 테스트에 시계가 늘어나지 않게 CPU 시간으로 잰다.
  const c0 = process.cpuUsage();
  const pos = layoutGraph(300, edges);
  const c = process.cpuUsage(c0);
  const ms = (c.user + c.system) / 1000;
  console.log(`layout 300x1000: ${ms.toFixed(0)}ms cpu`);
  assert.ok(ms < 3000);
  assert.ok(pos.every((p) => Number.isFinite(p.x)));
});

// 지식 지도 끌기 - 화면(ontology-map.tsx)과 같은 인자: 끌기 중 alpha는 DRAG_ALPHA를 향해 오르고, 놓으면 0을 향해 식는다.
test("끌기 중 지도가 떨리지 않고 놓은 뒤 3초 안에 멈춘다", () => {
  const edges: [number, number][] = [];
  let s = 1;
  while (edges.length < 1000) {
    s = (s * 1103515245 + 12345) % 2147483648;
    const a = s % 300;
    s = (s * 1103515245 + 12345) % 2147483648;
    const b = s % 300;
    if (a !== b) edges.push([a, b]);
  }
  const pos = layoutGraph(300, edges);
  const vel = pos.map(() => ({ x: 0, y: 0 }));
  // 노드 0에서 간선 두 단계 안
  const near = new Set([0]);
  for (let k = 0; k < 2; k++) for (const [a, b] of edges) {
    if (near.has(a)) near.add(b);
    if (near.has(b)) near.add(a);
  }
  const pinned = new Set([0]);
  pos[0] = { x: pos[0].x + 50, y: pos[0].y };
  let alpha = 0;
  let prev = pos.map((p) => ({ ...p }));
  const prevMove = pos.map(() => ({ x: 0, y: 0 }));
  let moved = 0, reversed = 0, farMax = 0;
  for (let step = 0; step < 60; step++) {
    alpha = nextAlpha(alpha, DRAG_ALPHA);
    stepLayout(pos, edges, alpha, pinned, vel);
    for (let i = 1; i < 300; i++) {
      const mx = pos[i].x - prev[i].x, my = pos[i].y - prev[i].y;
      const len = Math.hypot(mx, my);
      if (!near.has(i)) farMax = Math.max(farMax, len);
      if (step > 0 && len > 0.5) {
        moved++;
        if (mx * prevMove[i].x + my * prevMove[i].y < 0) reversed++;
      }
      prevMove[i] = { x: mx, y: my };
    }
    prev = pos.map((p) => ({ ...p }));
  }
  console.log(`drag: moved>0.5=${moved} reversed=${reversed} farMax=${farMax.toFixed(2)}`);
  assert.ok(reversed <= moved * 0.05, `방향 반전 ${reversed}/${moved}`);
  assert.ok(farMax <= 1, `먼 노드 최대 이동 ${farMax}`);
  pinned.clear();
  let last = Infinity;
  for (let step = 0; step < 180; step++) {
    alpha = nextAlpha(alpha, 0);
    const before = pos.map((p) => ({ ...p }));
    stepLayout(pos, edges, alpha, pinned, vel);
    last = Math.max(...pos.map((p, i) => Math.hypot(p.x - before[i].x, p.y - before[i].y)));
  }
  console.log(`release: 180걸음째 최대 이동 ${last.toFixed(4)}px`);
  assert.ok(last < 0.1);
});

// --- P579-2: SCHEMA.md `## 그 밖의 노트` 표가 note 노드에 분류를 붙인다 ---
const noteGraph = (table: string, paths: string[]) => {
  const fs: Record<string, string> = { "_ontology/SCHEMA.md": `## 객체 타입\n\n| 이름 | 한 줄 뜻 |\n|---|---|\n| 사람 | 사람 |\n\n## 그 밖의 노트\n\n| 분류 | 노트 |\n|---|---|\n${table}\n` };
  for (const p of paths) fs[p] = "본문\n";
  const t = [{ rel: "_ontology", isDir: true }, { rel: "objects", isDir: true }, ...Object.keys(fs).map((rel) => ({ rel, isDir: false }))];
  return buildOntologyGraph({ tree: t, files: Object.entries(fs).map(([rel, text]) => ({ rel, text })) });
};
const catOf = (g: ReturnType<typeof buildOntologyGraph>, file: string) => g.nodes.find((n) => n.file === file)?.category;

test("분류: 백틱 토큰만 경로, 폴더는 재귀, 파일 > 긴 폴더 > 위 행", () => {
  const g = noteGraph(
    ["| 가 | `a/` , 설명 `b.md` |", "| 나 | `a/x/` |", "| 다 | `a/x/y.md` |", "| 라 | `a/x/` |", "| 마 | c.md 백틱 없음 |"].join("\n"),
    ["a/p.md", "a/x/q.md", "a/x/y.md", "b.md", "c.md"],
  );
  assert.equal(catOf(g, "a/p.md"), "가");
  assert.equal(catOf(g, "a/x/q.md"), "나"); // 긴 폴더 > 짧은 폴더, 같으면 위 행
  assert.equal(catOf(g, "a/x/y.md"), "다"); // 파일 일치가 폴더를 이긴다
  assert.equal(catOf(g, "b.md"), "가");
  assert.equal(catOf(g, "c.md"), undefined); // 백틱 밖 글은 무시
  assert.equal(g.legend.uncategorized, 1);
});

test("분류: .md가 아닌 토큰은 아무 노드도 안 바꾼다", () => {
  const g = noteGraph("| 가 | `img/`, `img/a.png` |", ["img/a.md", "z.md"]);
  assert.equal(catOf(g, "img/a.md"), "가"); // 폴더 토큰은 폴더 아래 .md를 건다
  const g2 = noteGraph("| 가 | `img/a.png`, `img` |", ["img/a.md", "z.md"]);
  assert.equal(catOf(g2, "img/a.md"), undefined);
  assert.equal(g2.legend.noteCategories.length, 0);
  assert.equal(g2.legend.uncategorized, 2);
});

test("분류: templates/는 노드가 아니다", () => {
  const g = noteGraph("| 가 | `x.md` |", ["x.md", "templates/고객.md"]);
  assert.equal(g.nodes.some((n) => n.file.startsWith("templates/")), false);
  assert.equal(g.legend.notes, 1);
});

test("분류: quiry SCHEMA 표 -> 27장이 10개 분류, 미분류 0", () => {
  const table = [
    "| 개요와 이력 | `quiry.md`, `결정이력.md`, `용어.md` | [[quiry]] |",
    "| 설계 정본 | `설계/설계-v2.md`, `설계/quiry-설계.md` | [[quiry]] |",
    "| 설계 부문 | `설계/위젯과로더.md`, `설계/알림.md`, `설계/이벤트버스.md`, `설계/권한모델.md`, `설계/고객식별.md` | [[quiry]] |",
    "| 디자인 | `설계/디자인.md`, `설계/테마토큰.md`, `설계/UX라이팅.md` | [[quiry]] |",
    "| 설계 레퍼런스 | `설계/레퍼런스/` 아래 세 문서와 `img/` | [[quiry]] |",
    "| 옛 스펙 | `설계/스펙-v1.md` (문의채팅 시절 초안이고 설계-v2가 대체) | [[quiry]] |",
    "| 운영 | `운영/quiry-운영.md`, `운영/리소스와-비밀값.md`, `운영/설치와-연동.md` | [[quiry]] |",
    "| 측정 기록 | `운영/성능측정-20261128.md` | [[사이트-교체]] |",
    "| 이관 | `이관/quiry-이관.md`, `이관/수집결과.md`, 수집한 json 두 개 | [[quiry-이관]] |",
    "| 브랜드 | `브랜드/` 아래 문서와 `로고/`, `img/` | [[quiry]] |",
  ].join("\n");
  const notes = [
    "quiry.md", "결정이력.md", "용어.md", "브랜드/레퍼런스-로고.md", "브랜드/로고-가이드.md", "브랜드/로고-방법론.md", "브랜드/브랜드.md",
    "설계/UX라이팅.md", "설계/quiry-설계.md", "설계/고객식별.md", "설계/권한모델.md", "설계/디자인.md",
    "설계/레퍼런스/디자인시스템-실측과-감사.md", "설계/레퍼런스/위젯-레퍼런스.md", "설계/레퍼런스/콘솔-레퍼런스.md",
    "설계/설계-v2.md", "설계/스펙-v1.md", "설계/알림.md", "설계/위젯과로더.md", "설계/이벤트버스.md", "설계/테마토큰.md",
    "운영/quiry-운영.md", "운영/리소스와-비밀값.md", "운영/설치와-연동.md", "운영/성능측정-20261128.md", "이관/quiry-이관.md", "이관/수집결과.md",
  ];
  assert.equal(notes.length, 27);
  const g = noteGraph(table, [...notes, "templates/고객.md", "templates/제품.md", "templates/프로젝트.md"]);
  assert.equal(g.legend.notes, 27);
  assert.equal(g.legend.noteCategories.length, 10);
  assert.equal(g.legend.noteCategories.reduce((a, c) => a + c.count, 0), 27);
  assert.equal(g.legend.uncategorized, 0);
  assert.equal(catOf(g, "설계/스펙-v1.md"), "옛 스펙");
  assert.equal(catOf(g, "브랜드/로고-가이드.md"), "브랜드");
});

// P603 결정 5: 1,000 이하는 전 쌍 식 그대로, 초과는 격자. 
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { capGraph, MAX_DRAWN, type OntologyGraph } from "./ontology-graph.ts";

function ringEdges(n: number): [number, number][] {
  return Array.from({ length: n }, (_, i) => [i, (i * 7 + 1) % n] as [number, number]).filter(([a, b]) => a !== b);
}

test("layoutGraph: 1,000 이하는 옛 식과 같은 좌표, 초과는 옛 식에 가까운 좌표, 3,000 노드는 3초 안", () => {
  const old = execFileSync("git", ["show", "HEAD:apps/teams/lib/ontology-graph.ts"], { encoding: "utf8", cwd: join(import.meta.dirname, "../../..") });
  const dir = mkdtempSync(join(tmpdir(), "og-"));
  // 옛 파일의 반발만 전 쌍으로 강제한다(GRID_MIN 무한대 - 이 상수가 없는 옛 파일이면 그대로 전 쌍).
  writeFileSync(join(dir, "old.ts"), old.replace(/from "\.\//g, `from "${join(import.meta.dirname)}/`).replace("export const GRID_MIN = 1000;", "export const GRID_MIN = Infinity;"));
  return import(join(dir, "old.ts")).then((o) => {
    const e9 = ringEdges(900);
    const a9 = layoutGraph(900, e9, { seed: 3, iterations: 60 });
    const b9 = o.layoutGraph(900, e9, { seed: 3, iterations: 60 });
    assert.deepEqual(a9, b9); // 1,000 이하는 비트까지 같다
    // 초과는 근사다 - 첫 걸음의 평균 오차가 간선 길이(60)에 비해 작아야 한다.
    const e12 = ringEdges(1200);
    const a12 = layoutGraph(1200, e12, { seed: 3, iterations: 1 });
    const b12 = o.layoutGraph(1200, e12, { seed: 3, iterations: 1 });
    const mean = a12.reduce((s, p, i) => s + Math.hypot(p.x - b12[i].x, p.y - b12[i].y), 0) / 1200;
    console.log(`1200 mean diff ${mean}`);
    assert.ok(mean < 1, `mean=${mean}`);
    const c0 = process.cpuUsage(); // 병렬로 도는 다른 시험에 흔들리지 않게 CPU 시간으로 잰다
    layoutGraph(3000, ringEdges(3000), { seed: 1 });
    const c1 = process.cpuUsage(c0);
    const ms = Math.round((c1.user + c1.system) / 1000);
    console.log(`3000 nodes: ${ms} ms`);
    assert.ok(ms < 3000, `${ms} ms`);
  });
});

test("capGraph: 상한 이하는 그대로, 초과는 차수 높은 순 상한 개와 다시 매긴 id", () => {
  const mk = (n: number): OntologyGraph => ({
    flat: true,
    nodes: Array.from({ length: n }, (_, i) => ({ id: i, file: `${i}.md`, label: `${i}`, kind: "plain" as const, degree: i === 5 ? 99 : 0, relationCount: 0 })),
    edges: [{ source: 5, target: 6, kind: "mention", directed: false }, { source: 5, target: n - 1, kind: "mention", directed: false }],
    legend: { types: [], relations: [], docs: 0, notes: 0, noteCategories: [], uncategorized: 0, mentions: 0 },
  });
  const small = mk(10);
  assert.equal(capGraph(small).graph, small);
  const big = capGraph(mk(MAX_DRAWN + 5));
  assert.equal(big.total, MAX_DRAWN + 5);
  assert.equal(big.graph.nodes.length, MAX_DRAWN);
  assert.ok(big.graph.nodes.some((n) => n.file === "5.md"));
  assert.ok(big.graph.nodes.every((n, i) => n.id === i));
  assert.ok(big.graph.edges.every((e) => e.source < MAX_DRAWN && e.target < MAX_DRAWN));
});
