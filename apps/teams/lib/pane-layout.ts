/** 홈 우측 칸 트리의 순수 규칙 (DESIGN.md §P600 결정 1, 2, 4, 5, 8). fs와 화면을 모른다.
 *
 *  잎(`pane`)은 칸 하나고 자기 탭 id 순서와 활성 탭을 가진다. 가지(`split`)는 방향과 자식 비율을 가진다.
 *  탭은 정확히 한 칸에만 든다. 탭의 정본은 `home.tabs`고, 여기는 그 탭을 어느 칸에 놓는지만 안다.
 *  `lib/home-session.ts`가 쓸 때 `reconcileLayout`을 거친다. */

export type Dir = "row" | "column";
export type Pane = { kind: "pane"; id: string; tabs: string[]; active: string | null };
export type Split = { kind: "split"; id: string; dir: Dir; children: PaneNode[]; ratios: number[] };
export type PaneNode = Pane | Split;
export type Layout = { root: PaneNode; focus: string };

type Size = { width: number; height: number };

/** P602 결정 1: 화면에 그려진 탭 줄 높이와 글 없는 대화 입력칸 높이(손잡이 줄 포함). */
export type Measured = { tab: number; input: number };

/** 결정 2(+P602 결정 1): 최소 칸 크기. 폭은 화면 기준값이고 높이는 `max(화면 기준값, 탭 줄 + 입력칸 x 2)`다.
 *  칸 수 상한은 없고 이것 하나가 막는다. 실측값이 없으면 화면 기준값만 쓴다. */
export function minPaneSize(screen: Size, measured?: Measured | null): Size {
  const byScreen = Math.max(200, Math.round(screen.height / 5));
  const byParts = measured ? measured.tab + measured.input * 2 : 0;
  return { width: Math.max(320, Math.round(screen.width / 6)), height: Math.max(byScreen, byParts) };
}

/** 결정 3: 이 크기의 칸을 `dir`로 절반씩 나눠도 두 칸 모두 최소 크기 이상인가. */
export function canSplit(size: Size, dir: Dir, screen: Size, measured?: Measured | null): boolean {
  const min = minPaneSize(screen, measured);
  return dir === "row" ? size.width / 2 >= min.width : size.height / 2 >= min.height;
}

/** P602 결정 4: 높이 `height`px인 `node`의 상하 가지가 최소 높이 `minH`를 못 지키면 비율을 고친다. 전부에 줄 만큼 크면
 *  모자란 칸을 최소 높이로 올리고 부족분을 남는 칸에서 비율대로 덜어 내며, 모자라면 균등으로 바꾼다. 칸은 닫지 않는다.
 *  좌우 가지는 높이를 그대로 물려준다. 고칠 것이 없으면 같은 객체를 돌려준다. */
export function fitHeights(l: Layout, height: number, minH: number): Layout {
  if (!(height > 0) || !(minH > 0)) return l;
  const EPS = 1e-6;
  const fit = (n: PaneNode, h: number): PaneNode => {
    if (n.kind === "pane") return n;
    let ratios = n.ratios;
    if (n.dir === "column") {
      const k = n.ratios.length;
      if (n.ratios.some((r) => r * h < minH - EPS)) {
        if (k * minH > h) ratios = n.ratios.every((r) => Math.abs(r - 1 / k) < EPS) ? n.ratios : n.ratios.map(() => 1 / k);
        else {
          const low = new Set<number>();
          let r = n.ratios;
          for (;;) {
            const lowSum = low.size * (minH / h);
            const free = n.ratios.reduce((a, x, i) => (low.has(i) ? a : a + x), 0);
            r = n.ratios.map((x, i) => (low.has(i) ? minH / h : (x * (1 - lowSum)) / free));
            const more = r.map((x, i) => (x * h < minH - EPS && !low.has(i) ? i : -1)).filter((i) => i >= 0);
            if (!more.length) break;
            more.forEach((i) => low.add(i));
          }
          ratios = r;
        }
      }
    }
    const rs = ratios;
    const children = n.children.map((c, i) => fit(c, n.dir === "column" ? rs[i] * h : h));
    const same = rs === n.ratios && children.every((c, i) => c === n.children[i]);
    return same ? n : { ...n, children, ratios: rs };
  };
  const root = fit(l.root, height);
  return root === l.root ? l : { ...l, root };
}

export function singlePane(tabs: string[], active?: string | null): Layout {
  const a = active && tabs.includes(active) ? active : (tabs[0] ?? null);
  return { root: { kind: "pane", id: "p1", tabs: [...tabs], active: a }, focus: "p1" };
}

export function panes(n: PaneNode): Pane[] {
  return n.kind === "pane" ? [n] : n.children.flatMap(panes);
}

export function findPane(l: Layout, id: string): Pane | undefined {
  return panes(l.root).find((p) => p.id === id);
}

export function paneOfTab(l: Layout, tabId: string): Pane | undefined {
  return panes(l.root).find((p) => p.tabs.includes(tabId));
}

function ids(n: PaneNode): string[] {
  return n.kind === "pane" ? [n.id] : [n.id, ...n.children.flatMap(ids)];
}

function freshId(l: Layout, prefix: "p" | "s"): string {
  const used = new Set(ids(l.root));
  let i = 1;
  while (used.has(prefix + i)) i++;
  return prefix + i;
}

function mapNode(n: PaneNode, f: (n: PaneNode) => PaneNode): PaneNode {
  return f(n.kind === "split" ? { ...n, children: n.children.map((c) => mapNode(c, f)) } : n);
}

function firstPane(n: PaneNode): Pane {
  return n.kind === "pane" ? n : firstPane(n.children[0]);
}

/** 결정 5: 빈 칸을 지우고, 자식이 하나 남은 가지는 부모로 접는다. 비율은 남은 자식끼리 다시 정규화한다. */
function prune(n: PaneNode): PaneNode | null {
  if (n.kind === "pane") return n.tabs.length ? n : null;
  const kept: { c: PaneNode; r: number }[] = [];
  n.children.forEach((c, i) => {
    const p = prune(c);
    if (p) kept.push({ c: p, r: n.ratios[i] });
  });
  if (kept.length === 0) return null;
  if (kept.length === 1) return kept[0].c;
  const sum = kept.reduce((a, k) => a + k.r, 0);
  return { ...n, children: kept.map((k) => k.c), ratios: kept.map((k) => k.r / sum) };
}

/** 소멸을 적용한다. 전부 비면 마지막 칸 하나가 0탭으로 남고(결정 5), 초점이 사라졌으면 첫 칸으로 간다. */
function settle(root: PaneNode, focus: string): Layout {
  const pruned = prune(root) ?? { ...firstPane(root), tabs: [], active: null };
  return { root: pruned, focus: panes(pruned).some((p) => p.id === focus) ? focus : firstPane(pruned).id };
}

// 탭만 빼고 빈 칸은 남겨 둔다. 대상 칸이 아직 있어야 하는 옮기기와 나누기가 쓴다.
function detach(l: Layout, tabId: string): PaneNode {
  return mapNode(l.root, (n) => {
    if (n.kind !== "pane" || !n.tabs.includes(tabId)) return n;
    const tabs = n.tabs.filter((t) => t !== tabId);
    const at = n.tabs.indexOf(tabId);
    return { ...n, tabs, active: n.active === tabId ? (tabs[Math.min(at, tabs.length - 1)] ?? null) : n.active };
  });
}

/** 탭 하나를 빼고 칸이 비면 소멸시킨다(결정 5). 없는 탭이면 그대로. */
export function removeTab(l: Layout, tabId: string): Layout {
  return paneOfTab(l, tabId) ? settle(detach(l, tabId), l.focus) : l;
}

/** 칸 안에 탭을 놓고 그 칸을 초점으로 삼는다. 이미 다른 칸에 있으면 옮긴다(`index` 없으면 끝). 원래 칸이 비면 소멸한다. */
export function moveTab(l: Layout, tabId: string, toPane: string, index?: number): Layout {
  if (!findPane(l, toPane)) return l;
  const detached = detach(l, tabId);
  const root = mapNode(detached, (n) => {
    if (n.kind !== "pane" || n.id !== toPane) return n;
    const rest = n.tabs.filter((t) => t !== tabId);
    rest.splice(index === undefined ? rest.length : Math.max(0, Math.min(index, rest.length)), 0, tabId);
    return { ...n, tabs: rest, active: tabId };
  });
  return settle(root, toPane);
}

/** 결정 3a: `tabId`를 새 칸으로 옮기며 `paneId` 칸을 `dir`로 절반씩 나눈다. 새 칸은 오른쪽(row) 또는 아래(column)이고
 *  `before`면 왼쪽 또는 위다. 칸에 탭이 하나뿐이면 나누지 않는다(빈 칸이 생긴다). 최소 크기 판정은 부르는 쪽이 `canSplit`으로 한다. */
export function splitPane(l: Layout, paneId: string, tabId: string, dir: Dir, before = false): Layout {
  return findPane(l, paneId)?.tabs.includes(tabId) ? dropTab(l, paneId, tabId, dir, before) : l;
}

/** 결정 3b: 어느 칸에 있든 `tabId`를 `paneId` 칸 가장자리의 새 칸으로 옮긴다. 방향 규칙은 `splitPane`과 같다.
 *  대상 칸이 그 탭 하나뿐이면 나누지 않는다. 원래 칸이 비면 소멸한다. 최소 크기 판정은 부르는 쪽이 한다. */
export function dropTab(l: Layout, paneId: string, tabId: string, dir: Dir, before = false): Layout {
  const target = findPane(l, paneId);
  const from = paneOfTab(l, tabId);
  if (!target || !from || (from.id === paneId && target.tabs.length < 2)) return l;
  const newId = freshId(l, "p");
  const sid = freshId(l, "s");
  const fresh: Pane = { kind: "pane", id: newId, tabs: [tabId], active: tabId };
  const root = mapNode(detach(l, tabId), (n) =>
    n.kind === "pane" && n.id === paneId
      ? { kind: "split", id: sid, dir, children: before ? [fresh, n] : [n, fresh], ratios: [0.5, 0.5] }
      : n,
  );
  return settle(root, newId);
}

/** 결정 4: 가지 `splitId`의 자식 `i`와 `i+1` 사이 구분선을 옮긴다. 두 자식의 합은 그대로고 앞 자식의 몫이 `first`가 된다.
 *  어느 쪽도 `minFrac`(최소 크기 / 가지 크기) 아래로 못 내려간다. 둘 다 지킬 수 없으면 그대로 돌려준다. */
export function resizeBoundary(l: Layout, splitId: string, i: number, first: number, minFrac: number): Layout {
  let changed = false;
  const root = mapNode(l.root, (n) => {
    if (n.kind !== "split" || n.id !== splitId || i < 0 || i + 1 >= n.ratios.length) return n;
    const sum = n.ratios[i] + n.ratios[i + 1];
    if (sum < 2 * minFrac) return n;
    const a = Math.max(minFrac, Math.min(sum - minFrac, first));
    const ratios = [...n.ratios];
    ratios[i] = a;
    ratios[i + 1] = sum - a;
    changed = true;
    return { ...n, ratios };
  });
  return changed ? { ...l, root } : l;
}

/** 결정 4: 구분선을 두 번 누르면 그 가지의 자식이 같은 비율로 돌아간다. */
export function equalize(l: Layout, splitId: string): Layout {
  const root = mapNode(l.root, (n) =>
    n.kind === "split" && n.id === splitId ? { ...n, ratios: n.children.map(() => 1 / n.children.length) } : n,
  );
  return { ...l, root };
}

export function focusPane(l: Layout, paneId: string): Layout {
  return findPane(l, paneId) ? { ...l, focus: paneId } : l;
}

/** 탭을 그 칸의 활성 탭으로 올리고 그 칸을 초점으로 삼는다(결정 6). */
export function activateTab(l: Layout, tabId: string): Layout {
  const p = paneOfTab(l, tabId);
  if (!p) return l;
  return { root: mapNode(l.root, (n) => (n.kind === "pane" && n.id === p.id ? { ...n, active: tabId } : n)), focus: p.id };
}

const MAX_DEPTH = 32;

function parseNode(v: unknown, depth: number): PaneNode | null {
  if (!v || typeof v !== "object" || depth > MAX_DEPTH) return null;
  const o = v as Record<string, unknown>;
  if (typeof o.id !== "string" || !o.id) return null;
  if (o.kind === "pane") {
    if (!Array.isArray(o.tabs) || !o.tabs.every((t) => typeof t === "string")) return null;
    const tabs = o.tabs as string[];
    return { kind: "pane", id: o.id, tabs, active: typeof o.active === "string" && tabs.includes(o.active) ? o.active : (tabs[0] ?? null) };
  }
  if (o.kind !== "split" || (o.dir !== "row" && o.dir !== "column")) return null;
  if (!Array.isArray(o.children) || o.children.length < 2 || !Array.isArray(o.ratios) || o.ratios.length !== o.children.length) return null;
  const ratios = o.ratios as unknown[];
  if (!ratios.every((r) => typeof r === "number" && Number.isFinite(r) && r > 0)) return null;
  const children: PaneNode[] = [];
  for (const c of o.children) {
    const p = parseNode(c, depth + 1);
    if (!p) return null;
    children.push(p);
  }
  const sum = (ratios as number[]).reduce((a, b) => a + b, 0);
  return { kind: "split", id: o.id, dir: o.dir, children, ratios: (ratios as number[]).map((r) => r / sum) };
}

/** 결정 8: 저장된 값 -> 배치. 깨졌거나 없으면 `undefined`(`reconcileLayout`이 한 칸으로 읽는다). 칸 id 중복도 깨진 것이다. */
export function parseLayout(v: unknown): Layout | undefined {
  if (!v || typeof v !== "object") return undefined;
  const o = v as Record<string, unknown>;
  const root = parseNode(o.root, 0);
  if (!root) return undefined;
  const all = ids(root);
  if (new Set(all).size !== all.length) return undefined;
  const ps = panes(root);
  return { root, focus: typeof o.focus === "string" && ps.some((p) => p.id === o.focus) ? o.focus : ps[0].id };
}

/** 결정 8: `tabIds`(정본 순서)에 맞춘다. 배치가 없으면 그 순서 그대로 칸 하나다. 없는 id는 버리고, 한 탭이 여러 칸에
 *  있으면 첫 칸만 갖고, 어느 칸에도 없는 탭은 초점 칸 끝에 붙인다. 비게 된 칸은 소멸한다. */
export function reconcileLayout(l: Layout | undefined, tabIds: string[]): Layout {
  if (!l) return singlePane(tabIds);
  const known = new Set(tabIds);
  const seen = new Set<string>();
  const root = mapNode(l.root, (n) => {
    if (n.kind !== "pane") return n;
    const tabs = n.tabs.filter((t) => {
      if (!known.has(t) || seen.has(t)) return false;
      seen.add(t);
      return true;
    });
    return { ...n, tabs, active: n.active && tabs.includes(n.active) ? n.active : (tabs[0] ?? null) };
  });
  const missing = tabIds.filter((t) => !seen.has(t));
  const focus = panes(root).some((p) => p.id === l.focus) ? l.focus : firstPane(root).id;
  const filled = missing.length
    ? mapNode(root, (n) =>
        n.kind === "pane" && n.id === focus ? { ...n, tabs: [...n.tabs, ...missing], active: n.active ?? missing[0] } : n,
      )
    : root;
  return settle(filled, focus);
}
