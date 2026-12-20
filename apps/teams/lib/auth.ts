/** Claude 장기 토큰 — 상태 읽기 · 저장 (DESIGN.md §0-4).
 *
 *  **엔진은 한 줄도 안 고친다**(제약 1). 여기가 하는 일은 `tick.sh:52-54`가 이미 정한 계약을
 *  따라 쓰는 것뿐이다 — 경로 `$TICKET_LOCAL/oauth-token`, 내용은 **개행 없는 한 줄**, 권한 `0600`.
 *  `.authwarn`은 건드리지 않는다: 엔진이 "이미 한 번 경고했다"를 적어 두는 자기 파일이고,
 *  토큰이 생기면 61행 조건이 먼저 꺼져 다시 보지 않는다(§0-4). */
import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { accessSync, constants, lstatSync, statSync } from "node:fs";
import { chmod, cp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { DEFAULT_LOCALE, t as translate, type Locale } from "./i18n.ts";
import { localDir } from "./paths.ts";
import { isMultiTokenAllowed, readMultiplay, registryPath } from "./projects.ts";
import { ENGINES, type EngineId } from "./workers.ts";

/** 레지스트리와 **같은 디렉터리**다(엔진의 `$LOCAL`). 규칙을 두 벌로 적지 않으려고
 *  `registryPath()`에서 파생시킨다 — `TICKET_LOCAL` 존중도 거기 한 곳에만 있다. */
export function tokenPath(): string {
  return path.join(path.dirname(registryPath()), "oauth-token");
}

export type AuthStatus = {
  path: string;
  /** 파일이 없으면 `null`. 있으면 mtime을 CLI `list`와 같은 표기로.
   *  **유효한지는 판정하지 않는다** — 다음 디스패치에서 드러난다(§0-4). */
  savedAt: string | null;
  /** 준비물 층 ⓪ — `claude` 실행파일의 절대경로, 없으면 `null`(§0-4 ⓪).
   *  버전을 묻지 않는다: 서버 렌더에 남의 프로세스를 붙이지 않는다. */
  cli: string | null;
};

export async function readAuth(): Promise<AuthStatus> {
  const p = tokenPath();
  const s = await stat(p).catch(() => null);
  // 층 ②가 몰 대상을 고르는 **그 함수** 그대로다 — 두 벌로 적으면 "있다고 했는데 눌렀더니
  // 없다"가 생긴다(§0-4 ⓪). PATH 훑기 몇 회라 서버 렌더에 붙여도 싸다.
  return { path: p, savedAt: s?.isFile() ? when(s.mtime) : null, cli: findClaude() };
}

// ── 다른 엔진의 상태 층 — 사실 둘만, 판정은 안 한다 (§0-4 §개정 `b0966e66`) ──────────
//
// §4-3 카탈로그(claude·codex·grok·agy)와 엔진 선택 컨트롤이 뜨면서, 엔진을 고르는 사람이
// 인증이 섰는지 볼 자리가 이 다이얼로그에 없었다. 여기서 여는 것은 **상태 층뿐**이다 —
// `login status`류 서브프로세스를 부르지 않고, `auth.json`의 JWT `exp`도 읽지 않는다
// (그 값을 재는 것은 아직 안 여는 발급·관리 층의 일이다).

export type OtherEngine = Exclude<EngineId, "claude">;

/** PATH에서 찾는 실행파일 이름은 **카탈로그 id 그 자체**다 — claude·codex·grok·agy 넷 다
 *  CLI 이름이 id와 같다. §27부터 `ENGINES[].argv[0]`은 dira 고정 경로 래퍼(§4-3 §27)라 더는
 *  PATH 이름이 아니다 — 원본 CLI를 찾을 때 그 값을 두 번째로 안 쓴다. */
function engineBin(id: EngineId): string {
  return id;
}

/** codex·grok의 자격증명 파일 자리(§4-3 §개정 표). agy는 파일이 아니라 macOS 키체인이라
 *  여기 없다 — `readOtherEngineAuth`가 그 엔진만 상시 문구로 답한다. */
const CRED_FILE: Partial<Record<OtherEngine, string>> = {
  codex: path.join(".codex", "auth.json"),
  grok: path.join(".grok", "auth.json"),
};

export type OtherEngineAuth = {
  engine: OtherEngine;
  /** `findExecutable(bin)`과 같은 값 — 없으면 `null`(§0-4 ⓪과 같은 축). */
  cli: string | null;
  /** 자격증명 파일의 절대경로. agy는 항상 `null`이다. */
  credPath: string | null;
  credMtime: string | null;
};

/** `home`은 테스트가 픽스처 디렉터리로 갈아 끼우는 자리다(`usage.ts`의 `root` 기본 인자와
 *  같은 관용구) — 실제 홈을 밟지 않고 파일 유무 두 갈래를 잰다. */
export async function readOtherEngineAuth(home = homedir()): Promise<OtherEngineAuth[]> {
  const others = ENGINES.filter((e): e is (typeof ENGINES)[number] & { id: OtherEngine } => e.id !== "claude");
  return Promise.all(
    others.map(async ({ id: engine }) => {
      const rel = CRED_FILE[engine];
      const credPath = rel ? path.join(home, rel) : null;
      const s = credPath ? await stat(credPath).catch(() => null) : null;
      return {
        engine,
        cli: findExecutable(engineBin(engine)),
        credPath: s ? credPath : null,
        credMtime: s ? when(s.mtime) : null,
      };
    }),
  );
}

/** 붙여 넣은 값을 저장할 형태로 만든다. 못 쓰면 사유를 던진다.
 *
 *  **검증은 "비어 있지 않다 · 공백과 개행이 없다"까지다.** 접두사(`sk-ant-oat…`)로 거르지
 *  않는다 — 그 형식은 우리 것이 아니고 바뀌면 멀쩡한 토큰을 GUI가 거부한다(§0-4).
 *  바깥 공백은 떨어낸다: 복사하면 줄바꿈이 딸려 오고 엔진도 `tr -d '\r\n'`으로 지운다. */
export function normalizeToken(raw: string, locale: Locale = DEFAULT_LOCALE): string {
  const t = raw.trim();
  if (!t) throw new Error(translate(locale, "auth.token.empty"));
  if (/\s/.test(t)) throw new Error(translate(locale, "auth.token.hasWhitespace"));
  return t;
}

/** 덮어쓴다 — 토큰은 하나뿐이라 이력을 남길 자리가 없다(§0-4 재발급 항).
 *  `writeFile`의 `mode`는 **새로 만들 때만** 먹는다. 재발급이 기존 파일에 쓰면 그때 권한이
 *  안 바뀌므로 `chmod`를 따로 부른다 — 0600은 이 파일의 요건이다. */
export async function saveToken(token: string): Promise<void> {
  const p = tokenPath();
  await mkdir(path.dirname(p), { recursive: true });
  await writeFile(p, token, { mode: 0o600 });
  await chmod(p, 0o600);
}

// ── 여러 계정 — `tokens.json` 그릇, `oauth-token`은 파생값이다 (DESIGN.md §0-13) ────
//
// **정본은 여기 하나다.** `oauth-token`은 `active`가 가리키는 토큰의 내용을 그대로 받는
// 파생 파일이고, 엔진 계약(개행 없는 한 줄 · `0600` · 같은 경로)은 `saveToken()` 그대로다 —
// `tokens.json`을 엔진은 보지도 않는다.

/** §0-13 §자리의 JSON 항목 그대로. `label`은 선택이고 `exhaustedUntil`은 자동 회전(P169-3)만 쓴다. */
export type TokenEntry = {
  id: string;
  label?: string;
  token: string;
  addedAt: string;
  enabled: boolean;
  exhaustedUntil: number | null;
};

type ClaudeTokens = { active: string; tokens: TokenEntry[] };

/** codex · grok 계정 하나(§0-23 §그릇). `TokenEntry`와 다섯 필드가 같지만 **`token` 칸이 없다** —
 *  자격증명은 `engines/<엔진>/<id>/` 디렉터리 안에 있고 여기는 이름표만 든다. */
export type ProfileEntry = {
  id: string;
  label?: string;
  addedAt: string;
  enabled: boolean;
  exhaustedUntil: number | null;
};
export type EngineProfiles = { active: string; profiles: ProfileEntry[] };

/** claude는 토큰 문자열, codex · grok은 프로필 디렉터리 이름표다(§0-23 §그릇) — 담는 모양이
 *  갈려서 최상위 키의 값 타입도 갈린다. */
export type TokensFile = { claude?: ClaudeTokens; codex?: EngineProfiles; grok?: EngineProfiles };

/** 레지스트리·`oauth-token`·키맵과 **같은 디렉터리**다. `tokenPath()`와 같은 한 줄. */
export function tokensPath(): string {
  return path.join(path.dirname(registryPath()), "tokens.json");
}

function tokenId(token: string): string {
  return createHash("sha256").update(token).digest("hex").slice(0, 12);
}

function newEntry(token: string, label?: string): TokenEntry {
  return { id: tokenId(token), label, token, addedAt: new Date().toISOString(), enabled: true, exhaustedUntil: null };
}

/** §0-13 §상태의 그 한 줄 — **여기 한 곳에만** 있다. P169-2(화면)·P169-3(회전)·P169-4(알림) 셋이
 *  전부 이 함수를 부른다. 두 벌로 적으면 화면은 "쓸 게 남았다"는데 회전은 안 도는 상태가 생긴다. */
export function isEligible(
  t: Pick<TokenEntry, "enabled" | "exhaustedUntil">,
  nowSec: number = Math.floor(Date.now() / 1000),
): boolean {
  return t.enabled && (t.exhaustedUntil == null || t.exhaustedUntil <= nowSec);
}

/** §0-10 ①의 제목이 상태로 갈리는 그 판정(요구 `6455b43a`) — 등록 0개(a)와 등록은 있는데
 *  `isEligible`이 0개(b)는 다른 문장이다. eligible을 안 본다 — 등록 여부만 본다. */
export function hasRegisteredToken(file: Pick<TokensFile, "claude">): boolean {
  return (file.claude?.tokens.length ?? 0) > 0;
}

/** 없음·깨짐·객체 아님 셋 다 `{}`다 — `analytics.ts`의 `readSettings`와 같은 관용구. */
async function readTokensFile(): Promise<TokensFile> {
  try {
    const o: unknown = JSON.parse(await readFile(tokensPath(), "utf8"));
    return o && typeof o === "object" && !Array.isArray(o) ? (o as TokensFile) : {};
  } catch {
    return {};
  }
}

/** `writeFile`의 `mode`는 새로 만들 때만 먹는다 — `saveToken()`과 같은 이유로 `chmod`를
 *  따로 부른다. 이 파일은 비밀을 **여러 개** 담으므로 `oauth-token`과 같은 등급인 `0600`이다. */
async function writeTokensFile(next: TokensFile): Promise<void> {
  const p = tokensPath();
  await mkdir(path.dirname(p), { recursive: true });
  await writeFile(p, JSON.stringify(next, null, 2) + "\n", { mode: 0o600 });
  await chmod(p, 0o600);
}

/** `oauth-token`은 여기서만 다시 쓴다. eligible이 하나도 없으면 지운다 →
 *  §0-4의 `Claude 토큰이 없습니다`가 저절로 뜬다(§0-13 §상태). */
async function syncOauthToken(file: TokensFile): Promise<void> {
  const engine = file.claude;
  if (!engine || !engine.tokens.some((t) => isEligible(t))) {
    await rm(tokenPath(), { force: true });
    return;
  }
  const active = engine.tokens.find((t) => t.id === engine.active);
  if (active) await saveToken(active.token);
}

/** `tokens.json`에 쓰는 유일한 통로. `active`가 바뀌든 상태가 바뀌든 이 함수를 지나가면
 *  `oauth-token` 파생값이 저절로 맞는다 — P169-2·3·4는 다음 상태를 만들어 여기 넘기기만 한다. */
export async function writeTokens(file: TokensFile): Promise<void> {
  await writeTokensFile(file);
  await syncOauthToken(file);
}

/** 지금 `oauth-token`의 내용. 없거나 `normalizeToken`이 거부하면(빈 파일 등) `null` —
 *  마이그레이션도 손편집 판정도 이 경우는 건너뛴다. */
async function currentOauthToken(): Promise<string | null> {
  const raw = await readFile(tokenPath(), "utf8").catch(() => null);
  if (raw == null) return null;
  try {
    return normalizeToken(raw);
  } catch {
    return null;
  }
}

/** 읽을 때마다 두 보정을 먼저 맞춘다 — 부르는 쪽은 어느 쪽도 몰라도 된다(§0-13 §자리).
 *  ① `tokens.json`이 없고 `oauth-token`만 있으면 그 값을 항목 하나로 들여온다(마이그레이션.
 *     **잃는 것이 0이다** — 지금 도는 큐의 인증이 그 파일 하나다).
 *  ② 목록 어디에도 없는 `oauth-token` 값이면(사람이 손으로 고쳤다) 덮어쓰지 않고 새 항목으로
 *     들여와 활성화한다. */
export async function readTokens(): Promise<TokensFile> {
  const file = await readTokensFile();
  const current = await currentOauthToken();
  if (current == null) return file;

  if (!file.claude) {
    const entry = newEntry(current);
    const next: TokensFile = { ...file, claude: { active: entry.id, tokens: [entry] } };
    await writeTokens(next);
    return next;
  }

  if (!file.claude.tokens.some((t) => t.token === current)) {
    const entry = newEntry(current);
    const next: TokensFile = { ...file, claude: { active: entry.id, tokens: [...file.claude.tokens, entry] } };
    await writeTokens(next);
    return next;
  }

  return file;
}

/** 추가한다 — 같은 토큰이면 항목이 늘지 않는다(같은 `id`).
 *
 *  **`active`는 안 건드린다** — `reconcileActive`에 맡긴다(§0-13 §화면, P179 뒤집힘). eligible한
 *  활성이 이미 있으면(중복 추가 포함) 그 자리에 머물고 새 항목은 `대기`로 들어간다. eligible이
 *  하나도 없을 때만(첫 토큰 · 전부 소진/비활성) 방금 넣은 항목이 그 판정으로 활성이 된다 —
 *  판정을 두 벌로 적지 않는다. 지금 쓸 토큰을 사람이 직접 고르는 손은 `setActiveToken`이다.
 *
 *  **잠금(§0-13 §잠금 계약 ①)에서는 append가 아니라 `active` 자리 교체다.** 이미 아는 토큰이면
 *  그 자리를 그대로 활성으로 삼고(항목 0개 변화), 새 토큰이면 지금 `active`가 놓인 인덱스를
 *  새 항목으로 갈아 끼운다 — 배열 길이가 안 늘어난다. 다른 인덱스의 항목(계약 ③이 지키는
 *  대상)은 안 건드린다. */
export async function addToken(
  raw: string,
  label?: string,
  locale: Locale = DEFAULT_LOCALE,
): Promise<TokenEntry> {
  const token = normalizeToken(raw, locale);
  const id = tokenId(token);
  const file = await readTokens();
  const tokens = file.claude?.tokens ?? [];
  const existing = tokens.find((t) => t.id === id);

  if (!(await isMultiTokenAllowed())) {
    if (existing) {
      await writeTokens({ ...file, claude: { active: existing.id, tokens } });
      return existing;
    }
    const entry = newEntry(token, label);
    const activeIdx = tokens.findIndex((t) => t.id === (file.claude?.active ?? ""));
    const replaceIdx = activeIdx >= 0 ? activeIdx : 0;
    const nextTokens = tokens.length === 0 ? [entry] : tokens.map((t, i) => (i === replaceIdx ? entry : t));
    await writeTokens({ ...file, claude: { active: entry.id, tokens: nextTokens } });
    return entry;
  }

  const entry = existing ?? newEntry(token, label);
  const nextTokens = existing ? tokens : [...tokens, entry];
  const active = reconcileActive(file.claude?.active ?? "", nextTokens);
  await writeTokens({ ...file, claude: { active, tokens: nextTokens } });
  return entry;
}

// ── 화면 — 목록 하나, 값은 가린다 (DESIGN.md §0-13 §화면 · P169-2) ────────────

/** 값 전체를 그리지 않는다 — `복사` 버튼도 만들지 않는다(§0-13 §화면). 짧으면 전부 가린다. */
function maskToken(token: string): string {
  return token.length <= 14 ? "•".repeat(token.length) : `${token.slice(0, 10)}…${token.slice(-4)}`;
}

/** §0-13 §화면의 네 상태. `대기`·`비활성`·`소진`은 `isEligible`의 두 축이고 `활성`은 지금
 *  `oauth-token`에 있는 것(`active`가 가리키는 항목) 하나뿐이다 — 축을 새로 안 만든다. */
export type TokenStatus =
  | { kind: "active" }
  | { kind: "pending" }
  | { kind: "disabled" }
  | { kind: "exhausted"; resumesAt: string };

export type TokenRow = {
  id: string;
  label: string;
  /** 실제로 저장된 값(없으면 빈 문자열) — 편집 칸의 초기값이다. `label`은 표시용
   *  순번 대체가 섞여 있어 그대로 프리필하면 "계정 1"이 문자 그대로 저장돼 버린다. */
  rawLabel: string;
  masked: string;
  addedAt: string;
  /** `t.id === engine.active` — `tokens.json`이 가리키는 그 한 항목(§0-13 §상태의 "공유").
   *  동시사용(§0-18)이 켜지면 eligible 전부가 `status.kind === "active"`로 보이므로, 배지만으로는
   *  이 행이 실제로 `active`가 가리키는 항목인지 구별할 수 없다 — `사용` 버튼이 이 값을 읽는다. */
  shared: boolean;
  status: TokenStatus;
};

/** 화면이 그리는 목록 그대로 — 원문 토큰은 여기서 나가지 않는다(가린 문자열만).
 *
 *  **잠금(§0-13 §잠금 계약 ②)에서는 행이 최대 하나다** — `active`가 가리키는 항목만 낸다.
 *  `tokens.json`이 이미 여러 개를 담고 있어도(계약 ③) 나머지는 파일에 그대로 남을 뿐 화면에
 *  안 나온다.
 *
 *  라벨 없는 행의 표시 이름(`계정 N` · `Account N`)이 로케일을 타므로 `locale`을 받는다 —
 *  파일을 읽는 것은 서버 액션 쪽(`readLanguage()`)이고 이 함수는 값만 받는다. 기본값이 있는 것은
 *  테스트·스크립트가 한국어 기준으로 부르기 때문이다(§0-16 §설정 노드). */
export async function readTokenRows(locale: Locale = DEFAULT_LOCALE): Promise<TokenRow[]> {
  const file = await readTokens();
  const engine = file.claude;
  if (!engine) return [];
  const now = Math.floor(Date.now() / 1000);
  const multiToken = await isMultiTokenAllowed();
  const source = multiToken ? engine.tokens : engine.tokens.filter((t) => t.id === engine.active);
  // §0-18 §동시사용 — 켜져 있으면 워커가 eligible 계정 전부를 이미 쓰고 있다(`multiplay.sh`의
  // 나머지 연산). 그때 `active`가 가리키는 한 항목만 `활성`으로 부르고 나머지를 `대기`로 부르면
  // 화면이 동작과 어긋난다 — eligible 전부를 `활성`으로 낸다. `다중계정 허용`이 꺼져 있으면
  // 행이 하나뿐이라 이 값은 결과를 안 바꾼다(§검증 6).
  const simultaneous = multiToken && (await readMultiplay());
  return source.map((t, i) => {
    const shared = t.id === engine.active;
    return {
      id: t.id,
      label: t.label ?? `${translate(locale, "settings.tokens.accountFallbackPrefix")} ${i + 1}`,
      rawLabel: t.label ?? "",
      masked: maskToken(t.token),
      addedAt: when(new Date(t.addedAt)),
      shared,
      // `active`가 가리키는 항목이어도 **eligible이 아니면 활성이 아니다** — eligible이 하나도
      // 없을 때 `active`는 되돌릴 값이 없어 그 자리에 머물지만(reconcileActive), 그때 `oauth-token`은
      // `writeTokens`가 이미 지웠다(§0-13 §상태). 가리키는 값과 실제로 쓰이는 값이 갈리는 그 한
      // 경우를 여기서 놓치면 방금 끈 토큰이 화면에 계속 `활성`으로 남는다.
      status:
        (simultaneous || shared) && isEligible(t, now)
          ? { kind: "active" }
          : !t.enabled
            ? { kind: "disabled" }
            : t.exhaustedUntil != null && t.exhaustedUntil > now
              ? { kind: "exhausted", resumesAt: when(new Date(t.exhaustedUntil * 1000)) }
              : { kind: "pending" },
    };
  });
}

/** `active`가 여전히 eligible이면 그대로 두고, 아니면 다음 eligible로 넘긴다(§0-13 §상태 —
 *  "활성 토큰을 비활성화·삭제하면 그 자리에서 다음 eligible로 넘어간다"). 하나도 없으면
 *  손대지 않는다 — eligible 0이면 `writeTokens`가 그 경우 `oauth-token`을 지운다.
 *
 *  `TokenEntry` · `ProfileEntry` 둘 다 이 판정에 필요한 세 필드(`id` · `enabled` ·
 *  `exhaustedUntil`)를 그대로 갖는다 — codex · grok 프로필에도 이 함수 그대로 쓴다(§0-23 §그릇,
 *  판정을 두 벌로 안 적는다). */
function reconcileActive<T extends { id: string; enabled: boolean; exhaustedUntil: number | null }>(
  active: string,
  entries: T[],
): string {
  const current = entries.find((e) => e.id === active);
  if (current && isEligible(current)) return active;
  return entries.find((e) => isEligible(e))?.id ?? active;
}

/** 행의 `활성화`/`비활성화` 버튼 — `enabled`만 바꾼다(§0-13 §상태: 이 축은 사람만 쓴다).
 *  `oauth-token` 쓰기는 `writeTokens` 안에서만 일어난다 — 이 함수도, 부르는 화면도 직접 쓰지 않는다. */
export async function setTokenEnabled(id: string, enabled: boolean): Promise<void> {
  const file = await readTokens();
  const engine = file.claude;
  if (!engine) return;
  const tokens = engine.tokens.map((t) => (t.id === id ? { ...t, enabled } : t));
  await writeTokens({ ...file, claude: { active: reconcileActive(engine.active, tokens), tokens } });
}

/** 행의 `사용` 버튼 — 지금 쓸 토큰을 사람이 직접 고른다(§0-13 §화면 · P179). eligible이면서
 *  공유(`shared`)가 아닌 행에만 붙는 버튼이라(§0-18 §동시사용) 대상은 이미 eligible이지만,
 *  목록에 없는 id가 오면 조용히 무시한다(방어). `비활성`·`소진`을 이걸로 활성화하지 않는다 —
 *  화면이 애초에 그 행엔 버튼을 안 그린다. */
export async function setActiveToken(id: string): Promise<void> {
  const file = await readTokens();
  const engine = file.claude;
  if (!engine || !engine.tokens.some((t) => t.id === id)) return;
  await writeTokens({ ...file, claude: { active: id, tokens: engine.tokens } });
}

/** 행의 라벨 편집(P180-1, §0-13 §라벨). `label`만 간다 — `active`도 손대지 않는다(다른 축과
 *  무관하다). 빈 값(trim 후)이면 키를 지운다 — `readTokenRows`의 `label ?? 계정 N`이 되살아난다. */
export async function setTokenLabel(id: string, label: string): Promise<void> {
  const file = await readTokens();
  const engine = file.claude;
  if (!engine) return;
  const trimmed = label.trim();
  const tokens = engine.tokens.map((t) => (t.id === id ? { ...t, label: trimmed || undefined } : t));
  await writeTokens({ ...file, claude: { active: engine.active, tokens } });
}

/** 행의 `삭제` 버튼 — 마지막 하나를 지워도 막지 않는다(§0-13 §상태). */
export async function deleteToken(id: string): Promise<void> {
  const file = await readTokens();
  const engine = file.claude;
  if (!engine) return;
  const tokens = engine.tokens.filter((t) => t.id !== id);
  const active = tokens.length ? reconcileActive(engine.active, tokens) : "";
  await writeTokens({ ...file, claude: { active, tokens } });
}

// ── codex · grok 프로필 — 계정 목록 (DESIGN.md §0-23 §그릇 §잠금 §화면) ────────────
//
// claude와 자격증명의 모양이 갈린다 — 토큰 문자열이 아니라 `~/.codex` · `~/.grok` 디렉터리
// 통째다. 그래서 담는 것은 그 디렉터리의 사본이고, `tokens.json`은 그 사본을 가리키는
// 이름표(`ProfileEntry`)만 든다. 잠금 · 활성 판정은 claude와 같은 함수(`isEligible` ·
// `reconcileActive`)를 그대로 쓴다 — 두 벌로 안 적는다.

export type ProfileEngine = Extract<OtherEngine, "codex" | "grok">;

/** 프로필 디렉터리가 있는 자리 — `tokens.json`과 같은 `<LOCAL>` 아래다(§0-23 §그릇). */
function engineProfileDir(engine: ProfileEngine, id: string): string {
  return path.join(path.dirname(registryPath()), "engines", engine, id);
}

/** 원본이 있는 곳 — `CRED_FILE`(자격증명 *파일*)의 부모 디렉터리다. 두 벌로 안 적는다. */
function engineHomeDir(home: string, engine: ProfileEngine): string {
  return path.join(home, path.dirname(CRED_FILE[engine]!));
}

/** `삭제` 버튼 — 항목과 그 프로필 디렉터리를 같이 지운다(§0-23 §화면). `tokens.json`을 먼저
 *  써서 화면이 항상 파일과 일치하게 하고, 디렉터리는 그 뒤에 지운다(claude `deleteToken`과
 *  같은 순서). */
export async function deleteEngineProfile(engine: ProfileEngine, id: string): Promise<void> {
  const file = await readTokensFile();
  const current = file[engine];
  if (!current) return;
  const profiles = current.profiles.filter((p) => p.id !== id);
  const active = profiles.length ? reconcileActive(current.active, profiles) : "";
  await writeTokens({ ...file, [engine]: { active, profiles } });
  await rm(engineProfileDir(engine, id), { recursive: true, force: true });
}

/** `담기` 버튼 — 터미널의 지금 로그인 상태(`home`의 `.codex` · `.grok`)를 통째로 복사한다
 *  (§0-23 §그릇). `id`는 무작위고 중복을 안 잡는다 — 같은 계정을 두 번 담으면 행이 둘 뜬다,
 *  사람이 라벨로 구분하고 지운다.
 *
 *  **잠금(§0-13 §잠금 계약 ①)에서는 append가 아니라 `active` 자리 교체다** — `addToken`과
 *  같은 규칙. 교체로 목록에서 빠진 옛 항목의 디렉터리는 §0-23 §잠금 계약 ③(*"디렉터리도
 *  안 지운다"*)을 따라 그대로 둔다 — 지우는 손은 `삭제` 버튼 하나뿐이다.
 *  ponytail: 그 디렉터리는 고아로 남는다 — 자동 회전이 뜨는 날 `engines/` 청소도 같이 연다. */
export async function captureEngineProfile(
  engine: ProfileEngine,
  home = homedir(),
): Promise<ProfileEntry> {
  const src = engineHomeDir(home, engine);
  await stat(src); // 원본이 없으면 여기서 던진다 — 버튼은 이미 비활성이지만 방어로 한 번 더 잰다

  const file = await readTokensFile();
  const profiles = file[engine]?.profiles ?? [];
  const id = randomUUID();
  const dir = engineProfileDir(engine, id);
  await mkdir(path.dirname(dir), { recursive: true });
  try {
    // Unix 소켓(예: app-server-daemon/daemon-updater.sock)은 cp가 복사하지 못하고 인증과도 무관하다
    await cp(src, dir, { recursive: true, filter: (from) => !lstatSync(from).isSocket() });
    await chmod(dir, 0o700);
  } catch (e) {
    await rm(dir, { recursive: true, force: true }); // 이번 시도가 만든 불완전 사본만 지운다(id는 방금 만든 무작위값)
    throw e;
  }
  const entry: ProfileEntry = { id, addedAt: new Date().toISOString(), enabled: true, exhaustedUntil: null };

  if (!(await isMultiTokenAllowed())) {
    const activeIdx = profiles.findIndex((p) => p.id === (file[engine]?.active ?? ""));
    const replaceIdx = activeIdx >= 0 ? activeIdx : 0;
    const nextProfiles =
      profiles.length === 0 ? [entry] : profiles.map((p, i) => (i === replaceIdx ? entry : p));
    await writeTokens({ ...file, [engine]: { active: entry.id, profiles: nextProfiles } });
    return entry;
  }

  const nextProfiles = [...profiles, entry];
  const active = reconcileActive(file[engine]?.active ?? "", nextProfiles);
  await writeTokens({ ...file, [engine]: { active, profiles: nextProfiles } });
  return entry;
}

/** 행의 `활성화`/`비활성화` 버튼 — claude `setTokenEnabled`와 같은 모양. */
export async function setEngineProfileEnabled(
  engine: ProfileEngine,
  id: string,
  enabled: boolean,
): Promise<void> {
  const file = await readTokensFile();
  const current = file[engine];
  if (!current) return;
  const profiles = current.profiles.map((p) => (p.id === id ? { ...p, enabled } : p));
  await writeTokens({ ...file, [engine]: { active: reconcileActive(current.active, profiles), profiles } });
}

/** 행의 `사용` 버튼 — claude `setActiveToken`과 같은 모양. */
export async function setActiveEngineProfile(engine: ProfileEngine, id: string): Promise<void> {
  const file = await readTokensFile();
  const current = file[engine];
  if (!current || !current.profiles.some((p) => p.id === id)) return;
  await writeTokens({ ...file, [engine]: { active: id, profiles: current.profiles } });
}

/** 행의 라벨 편집 — claude `setTokenLabel`과 같은 모양. 같은 계정을 두 번 담아 행이 둘 설 때
 *  사람이 이걸로 구분한다(§0-23 §그릇). */
export async function setEngineProfileLabel(
  engine: ProfileEngine,
  id: string,
  label: string,
): Promise<void> {
  const file = await readTokensFile();
  const current = file[engine];
  if (!current) return;
  const trimmed = label.trim();
  const profiles = current.profiles.map((p) => (p.id === id ? { ...p, label: trimmed || undefined } : p));
  await writeTokens({ ...file, [engine]: { active: current.active, profiles } });
}

/** 화면이 그리는 목록 — claude `TokenRow`와 같은 벌이지만 가릴 비밀이 없다(`masked` 칸 없음).
 *
 *  **잠금(§0-23 §잠금 계약 ②)에서는 행이 최대 하나다** — `active`가 가리키는 항목만 낸다.
 *  이미 여러 개를 담고 있어도(계약 ③) 나머지는 파일에 그대로 남을 뿐 화면에 안 나온다 —
 *  `readTokenRows`와 같은 필터. */
export type ProfileRow = {
  id: string;
  label: string;
  rawLabel: string;
  addedAt: string;
  shared: boolean;
  status: TokenStatus;
};

export async function readEngineProfileRows(
  engine: ProfileEngine,
  locale: Locale = DEFAULT_LOCALE,
): Promise<ProfileRow[]> {
  const file = await readTokensFile();
  const current = file[engine];
  if (!current) return [];
  const now = Math.floor(Date.now() / 1000);
  const multiToken = await isMultiTokenAllowed();
  const source = multiToken ? current.profiles : current.profiles.filter((p) => p.id === current.active);
  const simultaneous = multiToken && (await readMultiplay());
  return source.map((p, i) => {
    const shared = p.id === current.active;
    return {
      id: p.id,
      label: p.label ?? `${translate(locale, "settings.tokens.accountFallbackPrefix")} ${i + 1}`,
      rawLabel: p.label ?? "",
      addedAt: when(new Date(p.addedAt)),
      shared,
      status:
        (simultaneous || shared) && isEligible(p, now)
          ? { kind: "active" }
          : !p.enabled
            ? { kind: "disabled" }
            : p.exhaustedUntil != null && p.exhaustedUntil > now
              ? { kind: "exhausted", resumesAt: when(new Date(p.exhaustedUntil * 1000)) }
              : { kind: "pending" },
    };
  });
}

// ── ② 발급 — `claude setup-token`을 GUI가 pty로 몬다 (§0-4) ─────────────────

/** pty 한 덩어리를 **사람이 읽을 줄**로 바꾼다. 출력이 Ink TUI라 낱말 사이가 공백이 아니라
 *  커서 이동(`Opening\x1b[12Gbrowser`)이다 — 통째로 걷어내면 `Openingbrowser`가 된다.
 *  그래서 **가로 이동만 공백 한 칸으로 바꾸고** 나머지 escape를 지운다.
 *
 *  덩어리가 아니라 **누적 원문 전체**를 받는다. 매 폴링마다 다시 계산하는 대신 청크 경계에서
 *  잘린 escape를 이어 붙이는 상태를 안 들고 다니려는 것이다(원문은 수 KB고 120초 뒤 끝난다).
 *  ponytail: 이동 폭(`[46G`)을 공백 하나로 접는다 — 진행 로그지 터미널 재현이 아니다.
 *  배너 아스키아트를 지우는 것도 이 규칙이다(글자·숫자가 없는 줄은 버린다). */
export function ptyLines(raw: string): string[] {
  const text = raw
    // OSC — 색 질의(`\x1b]11;?`)와 하이퍼링크(`\x1b]8;;<URL>`). URL은 눈에 보이는 본문으로도
    // 한 번 더 나오므로 여기서 버려도 로그에서 사라지지 않는다
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-9;]*[GC]/g, " ") // CHA·CUF = 낱말 사이 간격
    .replace(/\x1b\[[0-9;?>=!]*[ -/]*[@-~]/g, "") // 나머지 CSI
    .replace(/\x1b./g, ""); // ESC 7 · ESC 8 …
  const out: string[] = [];
  for (const seg of text.split("\n")) {
    const line = seg.replace(/\s+/g, " ").trim();
    if (!/[A-Za-z0-9]/.test(line)) continue; // 배너 아스키아트·스피너 프레임
    if (line !== out[out.length - 1]) out.push(line); // Ink가 같은 줄을 다시 그린다
  }
  return out;
}

/** 다이얼로그가 그리는 것 전부. 세션이 없으면 `running: false` + 빈 로그다. */
export type SetupState = {
  running: boolean;
  lines: string[];
  /** 잡아서 저장까지 마쳤다. 층 ①이 이 값으로 바뀐다 */
  savedAt?: string;
  /** 실패 사유. **조용히 실패하지 않는다** — 화면이 이걸 그대로 보여주고 층 ③으로 안내한다 */
  error?: string;
};

/** **pty가 필수다.** 파이프로는 CLI가 첫 화면도 안 그린다(§0-4 실측표 1행).
 *
 *  `cat |`이 있는 이유: macOS `script`는 stdin이 **소켓**이면 `tcgetattr/ioctl: Operation not
 *  supported on socket`으로 즉시 죽는다. Node의 `stdio: "pipe"`가 소켓쌍이라 그냥 물리면 그
 *  경로다(실측). 셸 파이프는 진짜 `pipe(2)`라 `script`가 ENOTTY를 보고 pty를 연다.
 *  **stdin은 열린 채로 둔다**(실측표 2행) — 이 통로가 나중에 코드를 넣는 길이기도 하다.
 *
 *  `stty cols 200`이 있는 이유: 위 경로로 열린 pty는 winsize가 **0×0**이다(실측). 그대로 두면
 *  Ink가 좁게 잡아 토큰이 줄바꿈으로 쪼개진다.
 *
 *  마지막 `echo`가 있는 이유: **CLI가 끝난 것을 프로세스 종료로는 알 수 없다.** `sh`는 파이프라인
 *  두 짝을 다 기다리는데 `cat`은 우리가 stdin을 열어 두는 한 안 끝난다 — 즉시 죽는 스텁으로
 *  15초를 기다려도 `close`도 stdout `end`도 오지 않았다(실측). 그러면 실패 사유가 전부 "120초
 *  타임아웃"으로 뭉개진다. 그래서 **종료를 pty 안에서 한 줄로 실어 보낸다** — 프로세스 트리를
 *  헤집는 것보다 짧고, 종료 코드도 같이 온다. FIFO로 `cat`을 없애는 길은 막혀 있다: macOS는
 *  FIFO의 `tcgetattr`에 ENOTTY가 아니라 EOPNOTSUPP를 줘서 `script`가 그냥 죽는다(실측). */
const EXIT_MARK = "__dira_setup_exit:";
const setupCmd = (bin: string) =>
  "cat | script -q /dev/null sh -c " +
  // 홑따옴표 안이다 — 경로에 `'`가 있으면 명령이 갈라진다. 사람이 고른 경로가 아니라 PATH의
  // 디렉터리라 실현되기 어렵지만, 셸 문자열을 조립하는 자리라 값싸게 막아 둔다
  `'stty cols 200 rows 50; ${bin.replace(/'/g, "'\\''")} setup-token; echo "${EXIT_MARK}$?"'`;
const SETUP_TIMEOUT_MS = 120_000;
/** 매치가 원문 끝에 닿아 대기 중일 때, 새 청크가 더 안 오면 포기하고 지금까지 잡은 값으로
 *  확정하는 창(§0-4 §개정 `8f4712a6`). 같은 청크 안에서 이어 온 토막은 이 창을 안 쓴다 — 이건
 *  <그 뒤로 정말 더 안 온다>를 재는 마지막 그물이다. 픽스처 재현(`443dd1fa`)에서 갈린 두
 *  토막의 실제 간격은 한 자릿수 ms였다 — 500ms면 실물 pty 스케줄링 지연을 넉넉히 덮고도
 *  사람이 못 느낄 창이다(발급 전체가 이미 브라우저 승인을 낀 수 초~수십 초다).
 *
 *  `DIRA_TOKEN_IDLE_MS`는 **테스트 이음매다** — 제품은 안 읽고 아무도 안 심는다. 갈린 청크를
 *  재는 테스트(`lib/auth.test.ts` §개정 `8f4712a6`)가 이 창을 크게 덮어써서, 청크 간격과 이
 *  창의 경주를 판정에서 뺀다(그 자리는 매치 뒤 원문으로 확정한다). 창을 늘리는 수선이 아니다. */
const TOKEN_IDLE_MS = 500;
const tokenIdleMs = () => Number(process.env.DIRA_TOKEN_IDLE_MS) || TOKEN_IDLE_MS;
/** 남의 TUI를 긁는 일이라 접두사에 묶인다 — 저장 검증(`normalizeToken`)이 접두사로 거르지
 *  **않는** 것과 축이 다르다. 여기선 화면 잡음 속에서 토큰을 골라낼 표식이 이것뿐이다. */
const TOKEN_RE = /sk-ant-[A-Za-z0-9._-]{20,}/;

// ── 잡은 값이 진짜 토큰인가 — 설치본 CLI가 붙이는 그 요청 하나 (§0-8 §재개정) ─────────────
//
// `lib/usage.ts`의 잔여량 판정(§0-8 판정 2)과 **같은 요청 하나**다 — 두 벌로 안 적는다.
// 자격증명을 다루는 자리가 여기라 원본을 이 파일에 둔다.

export const CLAUDE_MESSAGES_URL = "https://api.anthropic.com/v1/messages";

/** 설치된 CLI 번들이 이 호출에 붙이는 헤더 그대로다(실측, CLI 2.1.234) — `anthropic-beta`
 *  없이 치면 이 토큰(`user:inference` 전용)의 응답에 unified 헤더가 안 실린다. */
const CLAUDE_PROBE_HEADERS = {
  "anthropic-beta": "oauth-2025-04-20",
  "anthropic-version": "2023-06-01",
  "content-type": "application/json",
  "user-agent": "claude-cli/2.1.234 (external, cli)",
  "x-app": "cli",
};

/** `max_tokens: 1` + 가장 싼 모델(haiku) — 이 호출은 **공짜가 아니다**, 재는 값이 재는 대상을
 *  먹으므로 입출력을 최소로 문다. */
const CLAUDE_PROBE_BODY = JSON.stringify({
  model: "claude-haiku-4-5-20251001",
  max_tokens: 1,
  system: [{ type: "text", text: "You are Claude Code, Anthropic's official CLI for Claude." }],
  messages: [{ role: "user", content: "hi" }],
});

/** 토큰 하나로 `POST /v1/messages`를 한 번 친다. **토큰은 이 함수를 안 떠난다** — 부르는 쪽이
 *  받는 것은 `Response`뿐이다. */
export function probeClaudeToken(token: string, timeoutMs = 5_000): Promise<Response> {
  return fetch(CLAUDE_MESSAGES_URL, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, ...CLAUDE_PROBE_HEADERS },
    body: CLAUDE_PROBE_BODY,
    // TTL 캐시가 부르는 쪽 것이므로 Next의 fetch 캐시는 끈다(같은 값을 두 겹으로 들지 않는다).
    cache: "no-store",
    signal: AbortSignal.timeout(timeoutMs),
  });
}

/** `TOKEN_RE`의 하한(`sk-ant-` 7자 + `{20,}`)이다 — 그보다 짧으면 애초에 안 잡혔다. */
const MIN_TOKEN_LEN = 27;
/** 재그리기 잔여물이 이만큼까지 붙는다고 본다(실측은 5자). 한 번이 API 호출 하나라 무한정
 *  묻지 않는다 — 깨끗하게 잡힌 보통 경우는 첫 판에 끝나 호출이 하나다. */
const MAX_TRIM = 24;

// ── 토큰을 escape 없는 텍스트에서 집는다 — 가리기도 같은 판정을 쓴다 (§0-4 §개정 `443dd1fa`) ──
//
// 실측(CLI 2.1.247): 폭 200칸을 잡아 줘도 Ink는 토큰 한 줄을 세 토막으로 그렸고(`sk-ant-oa` +
// 35자 + 61자), 토막 사이에 커서 이동 escape가 들어갔다 — `TOKEN_RE.exec(raw)`는 토막 하나가
// 20자를 못 채워 걸리지 않는다. 그래서 raw가 아니라 **escape를 걷어낸 텍스트**에서 집는다.

/** `\x1b[...[@-~]` 하나 — CSI 전부(커서 이동 포함)를 한 매처로 묶는다. `y`(sticky)라
 *  `lastIndex`에서만 걸고, 실패하면 한 글자만 걷는다(아래 `foldRaw`). */
const CSI_Y = /\x1b\[[0-9;?>=!]*[ -/]*[@-~]/y;
const OSC_Y = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/y;

/** raw를 escape 없는 "이어붙인" 텍스트로 접는다. `ptyLines`와 다르게 커서 이동을 공백으로
 *  바꾸지 않고 **지운다** — 토큰 토막 사이의 커서 이동은 사람이 보는 진짜 공백이 아니다.
 *  줄바꿈(`\r`·`\n`)도 같이 접는다 — 폭이 좁아 토큰이 줄바꿈으로 쪼개져도 이어 잡는다.
 *  `rawIndex[i]`는 `text[i]`가 raw의 어느 인덱스에서 왔는지다 — 마스킹이 원문 구간을
 *  되찾는 데 쓴다.
 *
 *  `gapAt[i]`는 `text[i]` 바로 앞이 **낱말 사이 간격**(CHA·CUF — `ptyLines`가 공백 한 칸으로
 *  바꾸는 그 escape)이었는지다. 토막 사이 재그리기도 같은 종류의 escape를 쓰므로(§개정
 *  `443dd1fa`) 이것만으로 "진짜 낱말 경계"와 "토큰 재그리기 이음매"를 가르지 않는다 — 이 값은
 *  `tokenGapCuts`가 후보 절삭 길이를 좁히는 데만 쓴다, 접기 자체는 안 바뀐다(§P359-2). */
function foldRaw(raw: string): { text: string; rawIndex: number[]; gapAt: boolean[] } {
  let text = "";
  const rawIndex: number[] = [];
  const gapAt: boolean[] = [];
  let pendingGap = false;
  let i = 0;
  while (i < raw.length) {
    OSC_Y.lastIndex = i;
    const osc = OSC_Y.exec(raw);
    if (osc) {
      i += osc[0].length;
      continue;
    }
    CSI_Y.lastIndex = i;
    const csi = CSI_Y.exec(raw);
    if (csi) {
      // ptyLines와 같은 판정(CHA·CUF) + 세로 이동(CUU·CUD·CNL·CPL·CUP·HVP)은 줄이 바뀐 자리다(§P575)
      if (/[GCABEFHf]$/.test(csi[0])) pendingGap = true;
      i += csi[0].length;
      continue;
    }
    const ch = raw[i];
    if (ch === "\x1b") {
      i += 2; // ESC 7 · ESC 8 같은 두 글자짜리
      continue;
    }
    if (ch === "\r" || ch === "\n") {
      pendingGap = true; // 줄바꿈도 낱말 사이 간격 후보다(§P575)
      i += 1;
      continue;
    }
    text += ch;
    rawIndex.push(i);
    gapAt.push(pendingGap);
    pendingGap = false;
    i += 1;
  }
  return { text, rawIndex, gapAt };
}

/** raw를 터미널처럼 칸 격자에 적용한 **최종 화면**의 줄들이다. 설치본 CLI(2.1.321 실측)의
 *  렌더러는 프레임이 바뀔 때 앞 프레임과 **다른 칸만** 쓰고 같은 글자가 있던 칸은 CHA로
 *  건너뛴다(오류 문구 `code`가 `c\x1b[57Gde`로 왔다) — 토큰 글자가 앞 화면(URL 줄)의 같은 칸과
 *  겹치면 raw에 그 글자가 아예 없다. `foldRaw`는 escape를 지우기만 해서 못 되살리고, 격자는
 *  앞 프레임이 남긴 글자를 그대로 들고 있어 되살린다. 폭-높이는 `setupCmd`의 `stty`와 같다.
 *  ponytail: 커서 이동-줄 지우기-줄바꿈-자동 줄넘김만 흉내 낸다. 글자 폭(wide char)은 1칸으로
 *  센다 — 토큰 줄은 절대 컬럼(CHA)으로 그려지므로 영향이 없다. */
function screenRows(raw: string, cols = 200, rows = 50): string[] {
  const buf: string[][] = [[]];
  let top = 0;
  let r = 0;
  let c = 0;
  let saved = [0, 0];
  const line = () => {
    while (buf.length <= top + r) buf.push([]);
    return buf[top + r];
  };
  const down = () => {
    if (r === rows - 1) top++;
    else r++;
    line();
  };
  let i = 0;
  while (i < raw.length) {
    OSC_Y.lastIndex = i;
    const osc = OSC_Y.exec(raw);
    if (osc) {
      i += osc[0].length;
      continue;
    }
    CSI_Y.lastIndex = i;
    const csi = CSI_Y.exec(raw);
    if (csi) {
      i += csi[0].length;
      const s = csi[0];
      const f = s[s.length - 1];
      if (/[?>=!]/.test(s[2] ?? "")) continue; // 모드 설정(`?25l` 등)은 커서를 안 옮긴다
      const ps = s.slice(2, -1).split(";").map((x) => parseInt(x, 10));
      const n = Number.isFinite(ps[0]) && ps[0] > 0 ? ps[0] : 1;
      const p0 = Number.isFinite(ps[0]) ? ps[0] : 0;
      if (f === "G" || f === "`") c = n - 1;
      else if (f === "C") c += n;
      else if (f === "D") c = Math.max(0, c - n);
      else if (f === "A") r = Math.max(0, r - n);
      else if (f === "B") r = Math.min(rows - 1, r + n);
      else if (f === "E") (r = Math.min(rows - 1, r + n)), (c = 0);
      else if (f === "F") (r = Math.max(0, r - n)), (c = 0);
      else if (f === "d") r = Math.min(rows - 1, n - 1);
      else if (f === "H" || f === "f") {
        r = Math.min(rows - 1, n - 1);
        c = (Number.isFinite(ps[1]) && ps[1] > 0 ? ps[1] : 1) - 1;
      } else if (f === "K") {
        const l = line();
        if (p0 === 2) l.length = 0;
        else if (p0 === 1) for (let k = 0; k <= c && k < l.length; k++) l[k] = " ";
        else l.length = Math.min(l.length, c);
      } else if (f === "X") {
        const l = line();
        for (let k = c; k < c + n && k < l.length; k++) l[k] = " ";
      } else if (f === "J") {
        if (p0 === 0) {
          line().length = Math.min(line().length, c);
          for (let k = top + r + 1; k < buf.length; k++) buf[k] = [];
        } else if (p0 === 2 || p0 === 3) for (let k = top; k < buf.length; k++) buf[k] = [];
      }
      line();
      continue;
    }
    const ch = raw[i];
    if (ch === "\x1b") {
      if (raw[i + 1] === "7") saved = [r, c];
      else if (raw[i + 1] === "8") [r, c] = saved;
      i += 2;
      continue;
    }
    i += 1;
    if (ch === "\r") c = 0;
    else if (ch === "\n") down();
    else if (ch === "\b") c = Math.max(0, c - 1);
    else if (ch >= " ") {
      if (c >= cols) (c = 0), down();
      const l = line();
      while (l.length < c) l.push(" ");
      l[c] = ch;
      c++;
    }
  }
  return buf.map((l) => l.join(""));
}

/** 최종 화면에서 집은 토큰 — 같은 토큰이 여러 번 그려졌으면 **마지막** 것이다. 화면의 한
 *  줄은 토큰 `Text` 하나라 뒤 안내문이 붙지 않는다(안내문은 다른 줄이다). */
function screenToken(raw: string): string | null {
  let hit: string | null = null;
  for (const row of screenRows(raw)) hit = TOKEN_RE.exec(row)?.[0] ?? hit;
  return hit;
}

/** `feed()`가 부른다 — escape 없는 이어붙인 텍스트에서 첫 토큰을 집는다. 토막 사이에 escape가
 *  있든 줄바꿈이 있든 `foldRaw`가 이미 이어 놨으므로 `TOKEN_RE`를 그대로 쓴다. */
function extractToken(raw: string): string | null {
  return TOKEN_RE.exec(foldRaw(raw).text)?.[0] ?? null;
}

/** 두 번째 축 — 매치가 나왔다는 것과 <머리를 다 봤다>는 것은 다르다(§0-4 §개정 `8f4712a6`).
 *  매치의 끝이 그때까지 쌓인 원문(escape 걷어낸 텍스트)의 끝에 닿아 있으면, 다음 청크가 같은
 *  토큰의 나머지 토막을 데려올 수 있다 — 아직 다 본 것이 아니다. 매치 뒤에 원문이 더 있으면
 *  (=끝에 안 닿아 있으면) 그 매치는 더 안 자란다는 뜻이라 그 자리에서 확정해도 된다.
 *  `feed()`가 이 값이 `null`이면(매치가 없거나 원문 끝에 닿아 있으면) idle 타이머로 미룬다. */
function tokenMatchClosed(raw: string): string | null {
  const { text } = foldRaw(raw);
  const m = TOKEN_RE.exec(text);
  if (!m || m.index + m[0].length === text.length) return null;
  return m[0];
}

/** `feed()`가 부른다 — 집은 토큰 구간 **안에서** 낱말 간격(`foldRaw`의 `gapAt`)이 있던 자리를
 *  전부 찾아 그 앞까지의 길이를 후보로 돌려준다(짧은 순).
 *
 *  CLI가 발급 성공 뒤에 붙이는 안내문(`Make sure to copy it now as you won't be able to see
 *  it again.` 류)이 Ink 레이아웃에서 낱말 사이 공백 없이 커서 이동 escape로만 이어지면(실측
 *  신고 `eabc009b`), `TOKEN_RE`의 탐욕 매치가 그 안내문까지 통째로 삼킨다 — 그 꼬리 길이는
 *  안내문 글자 수만큼이라 CLI 문구가 바뀌면 같이 는다(§0-4, 상수로 안 정한다). 그래서
 *  `verifiedToken`이 글자 하나씩 트림하는 대신 **낱말 경계**부터 확인하게 후보를 준다 —
 *  안내문이 몇 자든 낱말 수만큼의 요청으로 끝난다. */
function tokenGapCuts(raw: string): number[] {
  const { text, gapAt } = foldRaw(raw);
  const m = TOKEN_RE.exec(text);
  if (!m) return [];
  const cuts: number[] = [];
  for (let i = m.index + 1; i < m.index + m[0].length; i++) {
    if (gapAt[i]) cuts.push(i - m.index);
  }
  return cuts;
}

/** 집은 값을 저장 전에 한 번 찔러 본다 — **`foldRaw`가 이어 붙인 값은 토큰보다 길 수 있다.**
 *  커서 이동 escape를 적용하지 않고 *지우는* 탓에, Ink가 화면을 다시 그리면 그 잔여물이 토큰
 *  뒤에 그대로 달라붙고 `TOKEN_RE`가 상한 없는 탐욕 매치라 거기까지 삼킨다. 실측(2026-08-29):
 *  브라우저 인증이 113자를 저장해 401이었고 앞 108자가 200이었다. 경계가 `oat01` 한가운데
 *  떨어지면 `sk-ant-oa01-`이 나온다(2026-08-28 여섯 건, 전부 401).
 *
 *  **형식을 하드코딩하지 않는다**(§0-4) — 길이도 문자셋도 우리 것이 아니라 바뀌면 멀쩡한
 *  토큰을 거부하게 된다.
 *
 *  `gapCuts`(비어 있어도 된다, 기본값 `[]`)를 먼저 확인한다 — `tokenGapCuts`가 낱말 경계로
 *  좁혀 준 후보다. 원문 그대로가 통하면(보통 경우) 거기서 끝나 요청이 하나다. 거기서도 안
 *  통하면 남는 것은 재그리기의 작은 잔여물(실측 5자)이라 뒤에서 한 자씩 줄여 가며
 *  **인증되는 첫 값**을 고른다 — 이 상한(`MAX_TRIM`)은 그대로 둔다, 늘리는 것은 CLI 안내문
 *  길이에 맞춰 계속 손대야 하는 값이라 이 티켓이 닫으려는 것이다(§P359-2).
 *
 *  판정은 `200`이 아니라 **`401이 아니다`**다: 한도에 닿은 계정은 멀쩡한 토큰으로도 `429`를
 *  준다. 네트워크가 끊겨 한 번도 못 물어봤으면 잡은 값을 그대로 돌려준다 — 인증을 연결
 *  상태에 걸지 않는다(틀렸으면 워커가 401로 알려 준다). */
export async function verifiedToken(
  cand: string,
  locale: Locale = DEFAULT_LOCALE,
  gapCuts: number[] = [],
  /** 최종 화면에서 읽은 값(`screenToken`). 이어붙인 값의 절삭으로는 못 만드는 값이라(렌더러가
   *  건너뛴 글자) 낱말 경계 다음, 한 자씩 줄이기 전에 묻는다 — 종전 순서는 그대로 둔다. */
  screen: string | null = null,
): Promise<{ token: string } | { error: string }> {
  let asked = false;
  const seen = new Set<number>();
  const tryLen = async (n: number): Promise<string | undefined> => {
    if (n < MIN_TOKEN_LEN || n > cand.length || seen.has(n)) return undefined;
    seen.add(n);
    let res: Response;
    try {
      res = await probeClaudeToken(cand.slice(0, n));
    } catch {
      return undefined; // 타임아웃·단절 — 이 길이는 판정한 것이 아니다
    }
    asked = true;
    await res.arrayBuffer().catch(() => {}); // 헤더만 쓴다 — 본문은 읽어 버린다(소켓을 안 붙든다)
    return res.status !== 401 ? cand.slice(0, n) : undefined;
  };

  for (const n of [cand.length, ...gapCuts]) {
    const hit = await tryLen(n);
    if (hit !== undefined) return { token: hit };
  }
  if (screen && screen !== cand && screen.length >= MIN_TOKEN_LEN) {
    try {
      const res = await probeClaudeToken(screen);
      asked = true;
      await res.arrayBuffer().catch(() => {});
      if (res.status !== 401) return { token: screen };
    } catch {
      // 타임아웃·단절 — 판정한 것이 아니다
    }
  }
  for (let n = cand.length - 1; n >= MIN_TOKEN_LEN && cand.length - n <= MAX_TRIM; n--) {
    const hit = await tryLen(n);
    if (hit !== undefined) return { token: hit };
  }
  return asked
    ? { error: translate(locale, "auth.verify.notAuthenticated") }
    : { token: cand };
}

/** `view()`가 부른다 — `extractToken`과 **같은 자리**(`foldRaw` + `TOKEN_RE`)에서 찾은 토큰의
 *  자리를 raw의 원래 인덱스로 되짚어, 그 구간(토막 사이 escape·줄바꿈 포함) 전부를 가림
 *  문자열로 갈아 끼운다. 이 결과가 `ptyLines`로 가므로, 토막이 escape로 갈렸든 줄로
 *  갈렸든 화면엔 조각이 안 남는다. */
function maskTokens(raw: string): string {
  const { text, rawIndex } = foldRaw(raw);
  const re = new RegExp(TOKEN_RE, "g");
  let masked = "";
  let cursor = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const start = rawIndex[m.index];
    const end = rawIndex[m.index + m[0].length - 1] + 1;
    masked += raw.slice(cursor, start) + "sk-ant-…";
    cursor = end;
  }
  return masked + raw.slice(cursor);
}

// ponytail: 토큰은 머신당 하나라 동시에 몰 이유가 없다 — 세션도 하나다.
let setup: {
  child: ChildProcess;
  raw: string;
  timer: NodeJS.Timeout;
  /** 매치가 원문 끝에 닿은 채로 대기 중일 때만 돈다 — 새 청크가 오면 지우고 다시 잰다. */
  idleTimer?: NodeJS.Timeout;
  settled: boolean;
  savedAt?: string;
  error?: string;
} | null = null;

function view(s: NonNullable<typeof setup> | null): SetupState {
  if (!s) return { running: false, lines: [] };
  return {
    // 토큰을 잡은 직후 `settled`는 잠기지만 저장은 비동기다 — 그 사이 창은 `savedAt`도
    // `error`도 없다. 그 창에서 running을 꺼 버리면 폴링 effect가 정리되고 뒤늦게 채워진
    // `savedAt`을 화면이 다시 못 묻는다(§0-13 §저장이 끝나면). 정착은 저장(또는 저장 실패)이
    // 기록된 뒤에만 보인다 — 판정을 여기 한 자리에 둔다.
    running: !s.settled || (s.savedAt === undefined && s.error === undefined),
    // CLI는 토큰을 화면에 그대로 찍는다. 여기는 파일이 아니라 **화면**이라 가린다 — 이미
    // 제자리에 저장했으므로 사람이 이 값을 눈으로 옮겨 적을 일이 없다. 줄로 접기(`ptyLines`)
    // **전에** raw에서 가려야 토막(§0-4 §개정 `443dd1fa`)이 조각으로 안 남는다.
    lines: ptyLines(maskTokens(s.raw))
      // 종료 표식은 우리가 심은 것이지 CLI가 사람에게 한 말이 아니다 — 로그에서 뺀다
      .filter((l) => !l.startsWith(EXIT_MARK)),
    savedAt: s.savedAt,
    error: s.error,
  };
}

/** 프로세스 그룹째 죽인다. `detached`로 띄웠으므로 `-pid`가 그룹이다 — `script`·`cat`·`claude`
 *  셋이라 자식만 죽이면 pty를 문 `claude`가 남아 다음 시도를 막는다(§0-4). */
function kill(s: NonNullable<typeof setup>): void {
  clearTimeout(s.timer);
  try {
    if (s.child.pid) process.kill(-s.child.pid, "SIGKILL");
  } catch {
    // 이미 죽었다
  }
}

function settle(s: NonNullable<typeof setup>, error?: string): void {
  if (s.settled) return;
  s.settled = true;
  s.error = error;
  clearTimeout(s.idleTimer);
  kill(s);
}

/** PATH에서 실행파일 하나를 **우리가** 찾는다. 셸에게 맡기면 못 찾았을 때 손에 남는 것이 종료
 *  코드 `127`뿐이고, 사람은 그 숫자에서 원인을 못 읽는다 — §0-4의 "조용히 실패하지 않는다"는
 *  사유가 읽힐 때만 지켜진다(`bcf66f01`). 찾았으면 절대경로를 그대로 몬다.
 *  §0-4 §개정(`b0966e66`)에서 `findClaude()`가 하드코딩했던 이름을 뺐다 — 판정 원본은 이
 *  함수 하나고, 엔진마다 두 벌로 적지 않는다.
 *  ponytail: PATH만 본다 — 셸 alias·function은 이 자식(`sh -c`)이 어차피 못 쓴다. */
export function findExecutable(name: string): string | null {
  // PATH 다음에 tick.sh:19와 같은 목록을 훑는다(.app은 launchd 기본 PATH라 ~/.local/bin이 안 보인다).
  const fallback = [path.join(homedir(), ".local/bin"), "/opt/homebrew/bin", "/usr/local/bin"];
  for (const dir of [...(process.env.PATH ?? "").split(":"), ...fallback]) {
    if (!dir) continue;
    const p = path.join(dir, name);
    try {
      if (!statSync(p).isFile()) continue; // 디렉터리도 X_OK를 통과한다
      accessSync(p, constants.X_OK);
      return p;
    } catch {
      // 없거나 실행 권한이 없다 — 다음 디렉터리
    }
  }
  return null;
}

/** claude 전용 별칭 — 층 ②가 몰 대상이 이 값이라 호출자를 두 벌로 안 바꾼다. 이름은
 *  카탈로그 파생이다(`engineBin`, §0-17 §개정 후보 11) — 카탈로그가 늘어도 훑는 이름은
 *  여기 하나에서만 는다. */
export function findClaude(): string | null {
  return findExecutable(engineBin("claude"));
}

/** exec 대상 판정 — `findClaude()`와 **다른 뜻**이다(DESIGN.md §24 §개정 <exec 자리 셋>).
 *  `findClaude()`는 <원본 CLI가 설치돼 있나>를 답해 화면(`readAuth().cli`)에 그대로 뜨고,
 *  이 함수는 <무엇을 몰 것인가>를 답해 실제 spawn/exec 소비자만 쓴다. 고정 경로
 *  (`$TICKET_LOCAL/bin/dira`, §24 계약 3의 별도 inode 사본)가 실행 가능하면 그것을, 아니면
 *  종전대로 PATH의 `claude`로 떨어진다 — TCC가 보는 이름을 하나로 모으는 것이 이 함수의
 *  존재 이유다. 한 함수에 두 뜻을 담으면 인증 화면이 고정 사본 경로를 설치 경로라고 보여준다. */
export function execClaude(): string | null {
  const fixed = path.join(localDir(), "bin", "dira");
  try {
    accessSync(fixed, constants.X_OK);
    return fixed;
  } catch {
    return findClaude();
  }
}

/** 층 ②를 시작한다. 앞선 시도가 남아 있으면 먼저 죽인다 — pty를 두 번 물 수 없다. */
export function startSetup(locale: Locale = DEFAULT_LOCALE): SetupState {
  stopSetup();
  const bin = execClaude();
  // 세션을 만들지 않고 그 자리에서 끝낸다 — 몰 대상이 없다. 다음 행동(층 ③)은 화면이 붙인다
  if (!bin) {
    return {
      running: false,
      lines: [],
      error: `${translate(locale, "auth.setup.pathNotFoundPrefix")}${process.env.PATH ?? ""}${translate(locale, "auth.setup.pathNotFoundSuffix")}`,
    };
  }
  const child = spawn("sh", ["-c", setupCmd(bin)], {
    stdio: ["pipe", "pipe", "pipe"],
    detached: true,
  });
  const s: NonNullable<typeof setup> = {
    child,
    raw: "",
    settled: false,
    timer: setTimeout(
      () => settle(s, `${SETUP_TIMEOUT_MS / 1000}${translate(locale, "auth.setup.timeoutSuffix")}`),
      SETUP_TIMEOUT_MS,
    ),
  };
  setup = s;

  // 매치를 확정한다 — `feed()`의 두 갈래(닿지 않은 매치 · idle 타임아웃)가 같은 마무리를 쓴다.
  const finalize = (token: string) => {
    s.settled = true; // 저장은 비동기다 — 다음 청크가 두 번 저장하지 않게 여기서 잠근다
    clearTimeout(s.idleTimer);
    kill(s);
    // 덮어쓰기가 아니라 목록 append다 — 활성은 `addToken`의 `reconcileActive` 판정을 그대로
    // 따른다(§0-13 §화면, P179). eligible한 활성이 이미 있으면 대기로 들어간다
    // 잡은 값을 그대로 안 담는다 — `verifiedToken`이 재그리기 잔여물을 떼어 낸다(위 주석)
    // 최종 화면에서 읽은 값도 같이 넘긴다 — 렌더러가 건너뛴 칸(앞 프레임과 같은 글자)까지 든
    // 유일한 값이다(위 `screenRows`)
    verifiedToken(token, locale, tokenGapCuts(s.raw), screenToken(s.raw))
      .then(async (v) => {
        if ("error" in v) {
          s.error = v.error;
          return;
        }
        await addToken(v.token, undefined, locale);
        s.savedAt = (await readAuth()).savedAt ?? undefined;
      })
      .catch((e: Error) => {
        s.error = `${translate(locale, "auth.setup.saveFailedPrefix")} ${e.message}`;
      });
  };

  const feed = (d: Buffer) => {
    if (s.settled) return;
    s.raw = (s.raw + d.toString()).slice(-256_000);
    clearTimeout(s.idleTimer); // 새 바이트가 왔다 — idle 그물을 다시 건다
    // raw가 아니라 escape를 걷어낸 텍스트에서 집는다(§0-4 §개정 `443dd1fa`) — 토막 사이에
    // 커서 이동 escape가 있거나 줄바꿈으로 접혀 있어도 `extractToken`이 이어서 잡는다
    //
    // 매치가 나왔다는 것만으로 확정하지 않는다(§0-4 §개정 `8f4712a6`) — `TOKEN_RE`의 하한이
    // `sk-ant-` 뒤 20자라 토막 하나만으로도 이미 매치가 성립한다. `tokenMatchClosed`는 매치
    // 뒤에 원문이 더 있을 때만(=다음 청크가 그 토큰의 나머지를 데려올 수 없을 때만) 값을
    // 준다 — 아직 원문 끝에 닿아 있으면 `null`이라 아래 idle 그물로 미룬다.
    const closed = tokenMatchClosed(s.raw);
    if (closed) {
      finalize(closed);
      return;
    }
    // 토큰이 먼저다 — 닿지 않은 매치가 없어도(=아직 못 잡았어도) 종료 표식이 왔으면 실패다
    const bye = s.raw.match(new RegExp(`${EXIT_MARK}(\\d+)`));
    if (bye) {
      settle(
        s,
        `${translate(locale, "auth.setup.endedWithCodeMid")}${bye[1]}${translate(locale, "auth.setup.endedWithCodeSuffix")}`,
      );
      return;
    }
    // 매치가 원문 끝에 닿은 채 대기 중이면(또는 아직 매치가 없으면) 새 바이트를 기다린다 —
    // 그러다 한동안 안 오면(§0-4 §셋째 근거) 지금까지 잡은 값으로 확정한다
    const pending = extractToken(s.raw);
    if (pending) {
      s.idleTimer = setTimeout(() => {
        if (!s.settled) finalize(pending);
      }, tokenIdleMs());
    }
  };
  child.stdout?.on("data", feed);
  child.stderr?.on("data", feed); // 같은 로그에 섞는다 — 사람이 볼 곳이 하나다
  child.on("error", (e) => settle(s, `${translate(locale, "auth.setup.execFailedPrefix")} ${e.message}`));

  /** 그물이지 주 경로가 아니다. **CLI의 종료는 위 `EXIT_MARK`가 알린다** — 즉시 죽는 스텁으로
   *  재 보니 `close`도 stdout `end`도 15초 동안 오지 않았다: `sh`가 `cat`을 기다리느라 살아
   *  있고, 그 `sh`가 stdout 파이프도 같이 쥐고 있다. 이 둘은 `sh`까지 죽었을 때만 온다. */
  const ended = () => settle(s, translate(locale, "auth.setup.endedNoToken"));
  child.stdout?.on("end", ended);
  child.on("close", ended); // stdout이 어떤 이유로 안 끝났을 때의 그물
  return view(s);
}

export function pollSetup(): SetupState {
  return view(setup);
}

/** 승인 뒤 브라우저가 주는 코드를 CLI에 넣는다(실측: 마지막 화면이 `Paste code here`다).
 *  `\r`인 이유는 pty에서 Enter가 CR이라서다. */
export function sendSetupCode(code: string): SetupState {
  if (!setup || setup.settled) return view(setup);
  setup.child.stdin?.write(code.trim() + "\r");
  return view(setup);
}

/** 다이얼로그를 닫으면 부른다. **자식을 남기지 않는다**(§0-4). */
export function stopSetup(): void {
  if (setup) kill(setup);
  setup = null;
}

/** CLI `list`와 같은 표기(`%Y-%m-%d %H:%M`). 서버에서 만든다 — 로컬 도구라 서버와 브라우저가
 *  같은 타임존이고, 클라이언트에서 포맷하면 하이드레이션만 시끄러워진다. */
function when(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
