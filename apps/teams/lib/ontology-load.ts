/** 온톨로지 지표 계산에 필요한 텍스트를 fs에서 모아 순수 함수(`computeOntologyMetrics`)에
 *  넘긴다 (DESIGN.md §온톨로지 화면의 설정성 표면 셋이 설정 다이얼로그로 간다 결정 3 — 판정
 *  코드는 한 줄도 안 갈리고, 그것을 부르는 자리만 `ontology/page.tsx`에서 여기로 내려온다).
 *
 *  `ontology/page.tsx`(위반 카드) - `app/actions.ts`의 `loadOntologyMetricsAction`(설정 >
 *  프로젝트 노드의 지표 칸, 별도 왕복) - `ontology/actions.ts`의 `fixOntologySchemaAction`(정리
 *  티켓 본문) 셋이 이 함수 하나를 같이 부른다 — 세 곳이 각자 계산하면 숫자가 갈릴 수 있다. */
import { readTextFile as readFileText, type ProtocolEntry } from "./protocols.ts";
import { computeOntologyMetrics, fmScalar, type OntologyMetrics } from "./ontology.ts";
import type { Locale } from "./i18n.ts";
import { buildOntologyGraph, type OntologyGraph } from "./ontology-graph.ts";

/** P603 결정 2 - 3: 본문 여러 장을 읽는 곳이 같이 쓰는 읽기. 동시 읽기 16개, 한 장 2초, 전체 예산(`budgetMs`,
 *  없으면 무제한). 2초 넘은 장과 못 읽은 장은 빈 본문이고, 예산이 다하면 아직 안 시작한 장은 읽지 않는다.
 *  `read`를 주입받는 것은 시험이 가짜 읽기를 쓰려는 것이다. */
export const READ_CONCURRENCY = 16;
export const READ_PER_FILE_MS = 2000;
export const MAP_BUDGET_MS = 10_000;

export async function readMany(
  rels: string[],
  read: (rel: string) => Promise<string | null>,
  opts: { concurrency?: number; perFileMs?: number; budgetMs?: number } = {},
): Promise<{ texts: Map<string, string>; read: number; total: number }> {
  const { concurrency = READ_CONCURRENCY, perFileMs = READ_PER_FILE_MS, budgetMs } = opts;
  const deadline = budgetMs === undefined ? Infinity : Date.now() + budgetMs;
  const texts = new Map<string, string>();
  let next = 0;
  let done = 0;
  const one = async (rel: string) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<null>((r) => {
      timer = setTimeout(() => r(null), perFileMs);
    });
    const text = await Promise.race([read(rel).catch(() => null), timeout]);
    clearTimeout(timer);
    if (text !== null) {
      texts.set(rel, text);
      done++;
    }
  };
  // 예산이 다하면 새 장을 시작하지 않는다. 이미 시작한 장은 한 장 2초 안에 끝난다.
  const worker = async () => {
    while (next < rels.length && Date.now() < deadline) await one(rels[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, rels.length) }, worker));
  // 못 읽은 장(2초 초과 포함)은 빈 본문으로 채워 호출부가 키 존재를 믿게 한다.
  for (const rel of rels) if (!texts.has(rel)) texts.set(rel, "");
  return { texts, read: done, total: rels.length };
}

const readText = (base: string) => async (rel: string) => (await readFileText(base, rel)).text ?? "";

export async function loadMetrics(base: string, tree: ProtocolEntry[], locale: Locale): Promise<OntologyMetrics> {
  const basename = (rel: string) => rel.split("/").at(-1) ?? rel;

  const schemaEntry = tree.find((e) => !e.isDir && e.rel === "_ontology/SCHEMA.md");
  const objectEntries = tree.filter((e) => !e.isDir && e.rel.startsWith("objects/") && e.rel.endsWith(".md"));
  const viewEntries = tree.filter((e) => !e.isDir && e.rel.startsWith("object-views/") && e.rel.endsWith(".md"));
  const logEntries = tree.filter((e) => !e.isDir && e.rel.startsWith("action-log/") && e.rel.endsWith(".md"));
  const typeFileEntries = tree.filter(
    (e) => !e.isDir && e.rel.startsWith("_ontology/object-types/") && e.rel.endsWith(".md"),
  );

  const wanted = [...(schemaEntry ? [schemaEntry] : []), ...objectEntries, ...viewEntries, ...logEntries, ...typeFileEntries];
  const { texts } = await readMany(wanted.map((e) => e.rel), readText(base));
  const text = (rel: string) => texts.get(rel) ?? "";
  const schemaText = schemaEntry ? text(schemaEntry.rel) : "";
  const objects = objectEntries.map((e) => ({ rel: e.rel, text: text(e.rel) }));
  const views = viewEntries.map((e) => ({ rel: e.rel, text: text(e.rel) }));
  const actionLogs = logEntries.map((e) => ({ date: basename(e.rel).replace(/\.md$/, ""), text: text(e.rel) }));
  const typeFiles = typeFileEntries.map((e) => ({ rel: e.rel, text: text(e.rel) }));

  const vaultNames = tree.filter((e) => !e.isDir && e.rel.endsWith(".md")).map((e) => basename(e.rel).replace(/\.md$/, ""));

  return computeOntologyMetrics({ schemaText, objects, views, actionLogs, typeFiles, vaultNames }, locale);
}

/** 트리의 객체 `title` 맵(P603) - `objects/**` 본문을 묶인 읽기로 읽는다. */
export async function loadObjectTitles(base: string, tree: ProtocolEntry[]): Promise<Map<string, string>> {
  const rels = tree.filter((e) => !e.isDir && e.rel.startsWith("objects/") && e.rel.endsWith(".md")).map((e) => e.rel);
  const { texts } = await readMany(rels, readText(base));
  const titles = new Map<string, string>();
  for (const [rel, text] of texts) {
    const title = fmScalar(text, "title");
    if (title) titles.set(rel, title);
  }
  return titles;
}

/** 지식 지도(P473)용 그래프 - 트리의 `.md`를 묶인 읽기(예산 10초)로 읽어 `buildOntologyGraph`에 넘긴다.
 *  못 읽은 장은 본문만 빈 채로 둔다(그 파일은 노드로 남고 링크만 없다). 읽은 장 수도 돌려준다(P603 결정 3). */
export async function loadOntologyGraph(
  base: string,
  tree: ProtocolEntry[],
): Promise<{ graph: OntologyGraph; read: number; total: number }> {
  const rels = tree.filter((e) => !e.isDir && e.rel.endsWith(".md")).map((e) => e.rel);
  const { texts, read, total } = await readMany(rels, readText(base), { budgetMs: MAP_BUDGET_MS });
  const files = rels.map((rel) => ({ rel, text: texts.get(rel) ?? "" }));
  return { graph: buildOntologyGraph({ tree, files }), read, total };
}
