/** 온톨로지 지식 지도 — 그래프 조립과 힘 배치, 둘 다 순수 함수 (DESIGN.md P473 결정 2·4).
 *
 *  fs를 import하지 않는다. 호출자(서버 페이지)가 트리와 `.md` 본문을 읽어 넘기고, 여기는
 *  노드·간선·범례 문자열만 만든다. 관계 줄 판정은 `parseObject`, 이름 해석은 `buildVault`를
 *  그대로 쓴다 — 두 번째 파서·해석기는 없다. */
import { fmScalar, isDiraFormat, parseObject } from "./ontology.ts";
import { buildVault } from "./markdown-wikilinks.ts";

export type GraphNodeKind = "object" | "doc" | "note" | "plain";
export type GraphNode = {
  id: number;
  /** 트리 상대경로 - 노드를 눌렀을 때 `?file=`에 실리는 값이다. 화면 글자가 아니다 */
  file: string;
  label: string;
  kind: GraphNodeKind;
  /** kind가 object일 때 타입 이름 */
  type?: string;
  /** kind가 note일 때 SCHEMA.md `## 그 밖의 노트` 표의 분류 이름. 어느 행에도 안 걸리면 undefined(미분류) */
  category?: string;
  description?: string;
  /** 들고나는 간선 수 - 노드 크기 */
  degree: number;
  /** 관계 간선 수(들고나는 것 합) - 카드의 관계 수 */
  relationCount: number;
};
export type GraphEdge = {
  source: number;
  target: number;
  kind: "relation" | "mention";
  /** 관계 타입 이름(relation일 때) */
  relation?: string;
  directed: boolean;
};
export type OntologyGraph = {
  flat: boolean;
  nodes: GraphNode[];
  edges: GraphEdge[];
  legend: {
    /** 노드가 있는 타입만. `order`는 SCHEMA 표 순서(색 배정 기준)이고 표에 없는 타입은 뒤에 붙는다 */
    types: { name: string; meaning: string; count: number; order: number }[];
    relations: { name: string; meaning: string }[];
    /** `문서` 노드 수 - 한 줄 뜻은 화면의 i18n이 쓴다 */
    docs: number;
    /** 숨김이 기본인 `그 밖의 노트` 수 */
    notes: number;
    /** 분류별 노트 수 - 표 순서, 노트가 있는 분류만 */
    noteCategories: { name: string; count: number }[];
    /** 어느 행에도 안 걸린 노트 수 */
    uncategorized: number;
    mentions: number;
  };
};
export type GraphFile = { rel: string; text: string };

function stripFm(text: string): string[] {
  const lines = text.split("\n");
  if (lines[0]?.trim() !== "---") return lines;
  const end = lines.findIndex((l, i) => i > 0 && l.trim() === "---");
  return end === -1 ? lines : lines.slice(end + 1);
}

/** 본문 첫 문단 - 제목 줄은 건너뛰고 빈 줄이 오기 전까지를 공백으로 잇는다. */
function firstParagraph(text: string): string {
  const out: string[] = [];
  for (const raw of stripFm(text)) {
    const s = raw.trim();
    if (!s || s.startsWith("#")) {
      if (out.length) break;
      continue;
    }
    out.push(s);
  }
  return out.join(" ");
}

/** `SCHEMA.md` §객체 타입 표 -> (이름, `한 줄 뜻` 열). 열 위치는 머리 줄에서 찾는다. */
function schemaTypes(text: string): { name: string; meaning: string }[] {
  const rows: { name: string; meaning: string }[] = [];
  let inSection = false;
  let col = -1;
  for (const raw of text.split("\n")) {
    const s = raw.trim();
    if (s.startsWith("## ")) {
      inSection = s.slice(3).trim().startsWith("객체 타입");
      col = -1;
      continue;
    }
    if (!inSection || !s.startsWith("|")) continue;
    const cells = s.split("|").slice(1, -1).map((c) => c.trim());
    if (cells[0] === "이름") {
      col = cells.indexOf("한 줄 뜻");
      continue;
    }
    if (!cells[0] || /^[-:]+$/.test(cells[0])) continue;
    rows.push({ name: cells[0], meaning: col >= 0 ? (cells[col] ?? "") : "" });
  }
  return rows;
}

/** `SCHEMA.md` `## 그 밖의 노트` 표 -> (분류, 백틱 경로 토큰들). 첫 칸이 분류, 둘째 칸의 백틱 토큰만 경로다. */
function schemaNoteRows(text: string): { name: string; paths: string[] }[] {
  const rows: { name: string; paths: string[] }[] = [];
  let inSection = false;
  for (const raw of text.split("\n")) {
    const s = raw.trim();
    if (s.startsWith("## ")) {
      inSection = s.slice(3).trim().startsWith("그 밖의 노트");
      continue;
    }
    if (!inSection || !s.startsWith("|")) continue;
    const cells = s.split("|").slice(1, -1).map((c) => c.trim());
    if (!cells[0] || cells[0] === "분류" || /^[-:]+$/.test(cells[0])) continue;
    rows.push({ name: cells[0], paths: [...(cells[1] ?? "").matchAll(/`([^`]+)`/g)].map((m) => m[1].trim()) });
  }
  return rows;
}

/** 노트 경로의 분류. 파일 일치 > 긴 폴더 > 위 행. `.md`도 `/`도 아닌 토큰은 노드가 없으니 무시한다. */
function categoryOf(rel: string, rows: { name: string; paths: string[] }[]): string | undefined {
  let best: { name: string; score: number } | undefined;
  for (const row of rows) {
    for (const p of row.paths) {
      const score = p === rel ? Infinity : p.endsWith("/") && rel.startsWith(p) ? p.length : -1;
      if (score > (best?.score ?? -1)) best = { name: row.name, score };
    }
  }
  return best?.name;
}

/** 범례 뜻에 실린 마크업을 벗긴다 - `[[이름]]`은 이름만, 백틱은 뺀다. */
function plain(s: string): string {
  return s.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, a, b) => b ?? a).replaceAll("`", "");
}

const WIKILINK = /\[\[([^\]]+)\]\]/g;

function linkTargets(text: string): string[] {
  return [...text.matchAll(WIKILINK)].map((m) => m[1].split("|")[0].trim().replace(/\.md$/, ""));
}

export function buildOntologyGraph(input: { tree: { rel: string; isDir: boolean }[]; files: GraphFile[] }): OntologyGraph {
  const dira = isDiraFormat(input.tree);
  const textOf = new Map(input.files.map((f) => [f.rel, f.text]));
  const vault = buildVault(input.tree, (rel) => rel);
  const noteRows = dira ? schemaNoteRows(textOf.get("_ontology/SCHEMA.md") ?? "") : [];
  const nodes: GraphNode[] = [];
  const idOf = new Map<string, number>();

  const mdFiles = input.tree.filter((e) => !e.isDir && e.rel.endsWith(".md")).map((e) => e.rel).sort();
  for (const rel of mdFiles) {
    const text = textOf.get(rel) ?? "";
    const base = rel.split("/").pop()!.replace(/\.md$/, "");
    let kind: GraphNodeKind = "plain";
    let type: string | undefined;
    let category: string | undefined;
    if (dira) {
      const seg = rel.split("/");
      if (rel.startsWith("_ontology/") || rel.startsWith("action-log/") || rel.startsWith("versions/") || rel.startsWith("templates/")) continue;
      if (seg[0] === "objects" && seg.length >= 3) {
        kind = "object";
        type = seg[1];
      } else if (seg[0] === "object-views") kind = "doc";
      else {
        kind = "note";
        category = categoryOf(rel, noteRows);
      }
    }
    idOf.set(rel, nodes.length);
    nodes.push({
      id: nodes.length,
      file: rel,
      label: (kind === "object" && (fmScalar(text, "title") || fmScalar(text, "name"))) || base,
      kind,
      type,
      category,
      description: kind === "plain" ? undefined : fmScalar(text, "description"),
      degree: 0,
      relationCount: 0,
    });
  }

  // 이름 -> 노드. 풀리지 않거나 노드가 없는 파일(_ontology, action-log)을 가리키면 undefined.
  const resolve = (name: string): number | undefined => {
    const href = vault[name];
    return href === undefined ? undefined : idOf.get(href);
  };

  const relations = new Map<string, GraphEdge>();
  const relPairs = new Set<string>();
  for (const node of nodes) {
    if (node.kind !== "object") continue;
    for (const [rname, target] of parseObject(textOf.get(node.file) ?? "").rels) {
      const to = resolve(target.replace(/\.md$/, ""));
      if (to === undefined || to === node.id) continue;
      const key = `${node.id}>${to}>${rname}`;
      if (relations.has(key)) continue;
      relations.set(key, { source: node.id, target: to, kind: "relation", relation: rname, directed: true });
      relPairs.add(`${Math.min(node.id, to)}-${Math.max(node.id, to)}`);
    }
  }

  const mentions = new Map<string, GraphEdge>();
  for (const node of nodes) {
    for (const name of linkTargets(textOf.get(node.file) ?? "")) {
      const to = resolve(name);
      if (to === undefined || to === node.id) continue;
      const pair = `${Math.min(node.id, to)}-${Math.max(node.id, to)}`;
      if (relPairs.has(pair) || mentions.has(pair)) continue;
      mentions.set(pair, { source: node.id, target: to, kind: "mention", directed: false });
    }
  }

  const edges = [...relations.values(), ...mentions.values()];
  for (const e of edges) {
    nodes[e.source].degree++;
    nodes[e.target].degree++;
    if (e.kind === "relation") {
      nodes[e.source].relationCount++;
      nodes[e.target].relationCount++;
    }
  }

  if (!dira) {
    return { flat: true, nodes, edges, legend: { types: [], relations: [], docs: 0, notes: 0, noteCategories: [], uncategorized: 0, mentions: 0 } };
  }

  const typeCount = new Map<string, number>();
  for (const n of nodes) if (n.type) typeCount.set(n.type, (typeCount.get(n.type) ?? 0) + 1);
  const all = schemaTypes(textOf.get("_ontology/SCHEMA.md") ?? "").map((t) => ({ ...t, count: typeCount.get(t.name) ?? 0 }));
  const known = new Set(all.map((t) => t.name));
  for (const [name, count] of [...typeCount].sort(([a], [b]) => a.localeCompare(b))) {
    if (!known.has(name)) all.push({ name, meaning: "", count });
  }
  const types = all.map((t, order) => ({ ...t, meaning: plain(t.meaning), order })).filter((t) => t.count > 0);

  const relNames = [...new Set(edges.flatMap((e) => (e.relation ? [e.relation] : [])))].sort();
  return {
    flat: false,
    nodes,
    edges,
    legend: {
      types,
      relations: relNames.map((name) => ({ name, meaning: plain(firstParagraph(textOf.get(`_ontology/link-types/${name}.md`) ?? "")) })),
      docs: nodes.filter((n) => n.kind === "doc").length,
      notes: nodes.filter((n) => n.kind === "note").length,
      noteCategories: noteRows
        .map((r) => r.name)
        .filter((n, i, a) => a.indexOf(n) === i)
        .map((name) => ({ name, count: nodes.filter((n) => n.kind === "note" && n.category === name).length }))
        .filter((c) => c.count > 0),
      uncategorized: nodes.filter((n) => n.kind === "note" && n.category === undefined).length,
      mentions: edges.filter((e) => e.kind === "mention").length,
    },
  };
}

/** 시드 고정 난수(mulberry32) - 같은 시드면 같은 수열이다. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type Point = { x: number; y: number };

/** 초기 좌표 - 반지름 100 안의 시드 난수 점. */
export function initialLayout(n: number, seed = 1): Point[] {
  const r = rng(seed);
  return Array.from({ length: n }, () => {
    const a = r() * Math.PI * 2;
    const d = Math.sqrt(r()) * 100;
    return { x: Math.cos(a) * d, y: Math.sin(a) * d };
  });
}

/** 끌기 중 alpha 목표값, alpha가 목표로 다가가는 비율, 이 아래로 식으면 멈춘다(d3-force 모양). */
export const DRAG_ALPHA = 0.1;
export const ALPHA_RATE = 0.03;
export const ALPHA_STOP = 0.004;
const DAMPING = 0.4;
/** 이 개수를 넘으면 반발을 격자로 계산한다. 이하에서는 전 쌍 식 그대로라 좌표가 같다. */
export const GRID_MIN = 1000;
const GAIN = 0.15; // 힘 -> 속도 배율. 반발 기울기가 커도 걸음이 발산하지 않게 한다.

export const nextAlpha = (alpha: number, target: number) => alpha + (target - alpha) * ALPHA_RATE;

/** 힘 한 걸음: 반발(전 쌍) + 간선 스프링 + 중심 당김을 속도에 더하고 감쇠한 뒤 좌표에 더한다.
 *  `alpha`는 힘의 세기(1 -> 0)이고 `pinned` 노드는 안 움직이며 속도 0이다(끌기). `vel`은 노드별 속도로
 *  호출 사이에 이어진다. 노드가 GRID_MIN을 넘으면 반발을 격자로 계산한다. */
export function stepLayout(pos: Point[], edges: [number, number][], alpha: number, pinned: Set<number> | undefined, vel: Point[]): void {
  const n = pos.length;
  const K = 60; // 이상 간선 길이
  const CUTOFF2 = (5 * K) * (5 * K);
  const dx = new Float64Array(n);
  const dy = new Float64Array(n);
  const repel = (i: number, j: number) => {
    let ex = pos[i].x - pos[j].x;
    let ey = pos[i].y - pos[j].y;
    let d2 = ex * ex + ey * ey;
    if (d2 < 0.01) {
      ex = (i - j) * 0.1;
      ey = 0.1;
      d2 = ex * ex + ey * ey;
    }
    if (d2 > CUTOFF2) return; // 멀리 있는 노드끼리는 안 민다 - 안 그러면 전 노드 합이 고립 노드를 바깥으로 밀어낸다
    const f = (K * K) / d2; // 반발 = K^2 / d, 단위벡터 곱하면 / d^2
    dx[i] += ex * f;
    dy[i] += ey * f;
    dx[j] -= ex * f;
    dy[j] -= ey * f;
  };
  if (n <= GRID_MIN) {
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) repel(i, j);
  } else {
    // 격자 근사 - 이웃 3x3 칸은 전 쌍으로, 컷오프(5K) 안의 먼 칸은 칸 무게중심 하나로 민다. 먼 칸의 힘은 칸마다 한 번
    // 구해 그 칸 노드 전부에 같이 더한다. 칸 지름은 1.5K(실측으로 고른 값)이고, 좌표가 넓게 퍼지면 칸 수가 2^16을 안 넘게 키운다.
    // ponytail: 한 칸에 노드가 몰리면 그 칸 안은 O(m^2)다. 심하면 칸을 쿼드트리로 쪼갠다.
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < n; i++) {
      x0 = Math.min(x0, pos[i].x); x1 = Math.max(x1, pos[i].x);
      y0 = Math.min(y0, pos[i].y); y1 = Math.max(y1, pos[i].y);
    }
    const C = Math.max(K * 1.5, Math.max(x1 - x0, y1 - y0) / 250);
    const W = Math.floor((x1 - x0) / C) + 1;
    const H = Math.floor((y1 - y0) / C) + 1;
    const cnt = new Int32Array(W * H);
    const sx = new Float64Array(W * H);
    const sy = new Float64Array(W * H);
    const next = new Int32Array(n);
    const head = new Int32Array(W * H).fill(-1);
    for (let i = 0; i < n; i++) {
      const c = Math.floor((pos[i].y - y0) / C) * W + Math.floor((pos[i].x - x0) / C);
      cnt[c]++;
      sx[c] += pos[i].x;
      sy[c] += pos[i].y;
      next[i] = head[c];
      head[c] = i;
    }
    const rc = Math.ceil(Math.sqrt(CUTOFF2) / C); // 컷오프가 몇 칸인가
    for (let cy = 0; cy < H; cy++) {
      for (let cx = 0; cx < W; cx++) {
        const c = cy * W + cx;
        if (!cnt[c]) continue;
        let fx = 0;
        let fy = 0;
        const mx = sx[c] / cnt[c];
        const my = sy[c] / cnt[c];
        for (let oy = Math.max(0, cy - rc); oy <= Math.min(H - 1, cy + rc); oy++) {
          for (let ox = Math.max(0, cx - rc); ox <= Math.min(W - 1, cx + rc); ox++) {
            if (Math.abs(ox - cx) <= 1 && Math.abs(oy - cy) <= 1) continue;
            const o = oy * W + ox;
            if (!cnt[o]) continue;
            const ex = mx - sx[o] / cnt[o];
            const ey = my - sy[o] / cnt[o];
            const d2 = ex * ex + ey * ey;
            if (d2 > CUTOFF2 || d2 < 0.01) continue;
            const f = (cnt[o] * K * K) / d2;
            fx += ex * f;
            fy += ey * f;
          }
        }
        for (let i = head[c]; i >= 0; i = next[i]) {
          dx[i] += fx;
          dy[i] += fy;
          // 이웃 3x3 칸 안은 전 쌍 - 쌍마다 한 번만 센다(i < j)
          for (let oy = Math.max(0, cy - 1); oy <= Math.min(H - 1, cy + 1); oy++) {
            for (let ox = Math.max(0, cx - 1); ox <= Math.min(W - 1, cx + 1); ox++) {
              for (let j = head[oy * W + ox]; j >= 0; j = next[j]) if (j > i) repel(i, j);
            }
          }
        }
      }
    }
  }
  for (const [a, b] of edges) {
    const ex = pos[a].x - pos[b].x;
    const ey = pos[a].y - pos[b].y;
    const d = Math.sqrt(ex * ex + ey * ey) || 0.01;
    const f = d / K; // 스프링 = d^2 / K, 단위벡터 곱하면 d / K
    dx[a] -= ex * f;
    dy[a] -= ey * f;
    dx[b] += ex * f;
    dy[b] += ey * f;
  }
  const MAX_STEP = 30; // 폭주 방지용 큰 상한 - 진동을 누르는 것은 감쇠다
  for (let i = 0; i < n; i++) {
    if (pinned?.has(i)) {
      vel[i].x = vel[i].y = 0;
      continue;
    }
    dx[i] -= pos[i].x * 0.15; // 중심 당김
    dy[i] -= pos[i].y * 0.15;
    let vx = (vel[i].x + dx[i] * GAIN * alpha) * (1 - DAMPING);
    let vy = (vel[i].y + dy[i] * GAIN * alpha) * (1 - DAMPING);
    const len = Math.sqrt(vx * vx + vy * vy);
    if (len > MAX_STEP) {
      vx *= MAX_STEP / len;
      vy *= MAX_STEP / len;
    }
    vel[i].x = vx;
    vel[i].y = vy;
    pos[i].x += vx;
    pos[i].y += vy;
  }
}

/** 수렴한 좌표. 같은 입력 + 같은 시드면 같은 좌표다. */
export function layoutGraph(
  n: number,
  edges: [number, number][],
  opts: { seed?: number; iterations?: number } = {},
): Point[] {
  const iterations = opts.iterations ?? 300;
  const pos = initialLayout(n, opts.seed ?? 1);
  const vel = pos.map(() => ({ x: 0, y: 0 }));
  for (let it = 0; it < iterations; it++) stepLayout(pos, edges, 1 - it / iterations, undefined, vel);
  return pos;
}

/** 지도가 그리는 노드 상한 (DESIGN.md P603 결정 6). */
export const MAX_DRAWN = 2000;

/** 노드가 상한을 넘으면 차수 높은 순(같으면 id 순) 상한 개만 남기고 id를 다시 매긴다. 간선은 양 끝이 남은 것만 둔다. */
export function capGraph(graph: OntologyGraph, max = MAX_DRAWN): { graph: OntologyGraph; total: number } {
  const total = graph.nodes.length;
  if (total <= max) return { graph, total };
  const keep = [...graph.nodes].sort((a, b) => b.degree - a.degree || a.id - b.id).slice(0, max).sort((a, b) => a.id - b.id);
  const remap = new Map(keep.map((n, i) => [n.id, i]));
  const nodes = keep.map((n, i) => ({ ...n, id: i }));
  const edges = graph.edges.flatMap((e) => {
    const source = remap.get(e.source);
    const target = remap.get(e.target);
    return source === undefined || target === undefined ? [] : [{ ...e, source, target }];
  });
  return { graph: { ...graph, nodes, edges }, total };
}
