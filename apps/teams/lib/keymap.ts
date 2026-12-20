/** 키맵 — 기본값 · 조합 매칭 · 충돌 검증 (DESIGN.md §0-6).
 *
 *  **기본값은 코드에 살고 파일은 바꾼 것만 담는다.** 그래서 기본키를 나중에 옮기면 손대지 않은
 *  사람의 키가 같이 따라온다 — 파일이 전부를 담으면 첫 저장 시점의 기본값이 영원히 굳는다.
 *
 *  **이 파일에는 `node:*`가 없다.** 키를 듣는 것도 그리는 것도 클라이언트 컴포넌트라
 *  (전환기 · 참견 칸 · 설정 다이얼로그) 여기가 번들로 간다 — `lib/urls.ts`가 순수한 것과 같은
 *  이유다(AGENTS.md). 그래서 **파일 읽기/쓰기(`keymapPath`·`readKeymap`·`writeKeymap`)는
 *  `lib/projects.ts`에 있다**: `registryPath()` 옆이고, 그 파일은 이미 `$LOCAL`의 주인이다.
 *  실측 — 여기서 `registryPath()`를 import하면(정적이든 `await import`든) 빌드가
 *  `chunking context does not support external modules (request: node:fs/promises)`로 깨진다.
 *
 *  `lib/i18n.ts`는 import한다 — 그 파일도 `node:*` 0이라 같이 번들로 가도 안 깨진다(§0-16). */
import { DEFAULT_LOCALE, t, type Locale } from "./i18n.ts";

export type ActionId =
  | "project.search"
  | "settings.open"
  | "board.search"
  | "board.new"
  | "board.request"
  | "nav.board"
  | "nav.workers"
  | "interject.send";

export type KeyAction = {
  id: ActionId;
  combo: string;
};

/** 목록 화면이 그리는 이름(§0-6 액션 표의 `이름` 열). 액션 id는 사람에게 보이지 않는다.
 *
 *  **상수에 안 굳힌다.** 이 배열은 모듈 로드 시 한 번 평가되므로 `name` 필드에 넣으면 그때의
 *  로케일에 영원히 묶인다 — `en` 사전이 차자마자 목록만 한국어로 남았다(6914f1d1 실측).
 *  값은 `lib/i18n.ts`의 `settings.keymap.action.<id>`에 있고, 부르는 자리가 로케일과 함께 묻는다. */
export const actionName = (locale: Locale, id: ActionId): string =>
  t(locale, `settings.keymap.action.${id}`);

/** §0-6 액션 표. **순서가 목록의 순서다**(전역 → 보드 → 이동 → 입력칸). */
export const DEFAULT_KEYMAP: KeyAction[] = [
  { id: "project.search", combo: "Mod+k" },
  // `Mod+,`(맥의 설정 관례)는 크롬이 페이지에 안 넘긴다 — 그 바로 오른쪽 물리 키다(§0-6 인벤토리).
  { id: "settings.open", combo: "Mod+;" },
  // 이름이 `보드 검색`이 아니다 — 이 키는 화면에 따라 하는 일이 갈린다(보드는 검색 칸 · 홈은
  // 대화 안에서 찾기 · 나머지는 페이지 내 찾기). 목록에 `보드`라고 적으면 화면이 거짓말을 한다(§0-6).
  { id: "board.search", combo: "Mod+f" },
  // 니모닉 글자가 막히면 그 낱말의 다음 자유 글자다(§0-6 인벤토리) — `ticket` → `t`✗ → `i`,
  // `worker` → `w`✗ `o`✗ `r`✗ `k`(이미 씀) → `e`. `Mod+/`는 사람이 이름으로 지목했다(`7fa34329`).
  { id: "board.new", combo: "Mod+i" },
  { id: "board.request", combo: "Mod+/" },
  { id: "nav.board", combo: "Mod+b" },
  { id: "nav.workers", combo: "Mod+e" },
  // 듣는 칸이 넷이다(참견 form · 홈 질의 칸 · 요구 접수 다이얼로그 · 답변 폼) — 이름에 `참견`을
  // 적으면 목록이 거짓말을 한다(§0-6). id는 `keymap.json`의 키라 안 바꾼다.
  { id: "interject.send", combo: "Mod+Enter" },
];

/** §11-19 결정 1·3 — 홈 좌측 표면 여섯을 고르는 고정 키(`⌘1`~`⌘6`). 액션 8개 밖이라
 *  `DEFAULT_KEYMAP`에 없다 — §0-7 `Esc`와 같은 부류로, 요구가 키를 지목했고 여섯이 한 벌이라
 *  사람이 못 바꾼다. 그래도 `validateBinding`은 이 여섯과 겹치는 지정을 거절해야 하므로 값은
 *  여기 하나뿐이다. 표면 배열(`SURFACES`, `home-ui.tsx`)과 순서로 짝짓는 것은 호출자 몫이다 —
 *  이 파일은 `Surface`를 모른다(`lib/tabs.ts`를 끌어오면 이 파일의 클라이언트 번들 계약이
 *  깨질 이유는 없지만 굳이 엮을 이유도 없다, 위 머리 주석 §순수 함수). */
export const SURFACE_COMBOS = ["Mod+1", "Mod+2", "Mod+3", "Mod+4", "Mod+5", "Mod+6"];

/** §P551 결정 7 - 홈에서 FAB의 새로 만들기(`⌘N`, 뒤에 숫자면 다이얼 순번)를 부르는 고정 키. */
export const FAB_COMBO = "Mod+n";

/** §P638 결정 3 - 홈 대화 드로어를 여닫는 고정 키(조합자 없음). */
export const DRAWER_COMBO = "\\";

export type Bindings = Record<ActionId, string>;

export type Keymap = {
  /** **8개 액션 전부.** 파일이 없어도 깨져도 완전하다 — 화면이 빈 칸을 그릴 일이 없다 */
  bindings: Bindings;
  /** 파일이 있는데 못 읽었다. 값으로 돌려주는 이유는 **화면이 알려야** 하기 때문이다 —
   *  조용히 기본값으로 돌아가면 사람은 자기가 바꾼 키가 왜 안 듣는지 알 길이 없다 */
  broken: boolean;
  /** 못 읽은 **사유 원문**(파싱 에러 · 권한 에러). `broken`이 판정이고 이건 근거다 —
   *  §비주얼 §22가 `Alert`에 요구하는 `font-mono` 원문 블록이 이 값이다. 삼키지 않는다 */
  error?: string;
  /** 파일이 있는 자리(`~` 축약). **깨졌을 때 사람이 열어야 하는 것**이라 같이 나른다 —
   *  `keymapPath()`는 서버 전용이고 이 값을 그리는 것은 클라이언트다(`auth.path`와 같은 규약) */
  path: string;
};

/** 기본값만으로 만든 완전한 바인딩. `readKeymap()`이 이 위에 파일을 얹는다. */
export function defaultBindings(): Bindings {
  return Object.fromEntries(DEFAULT_KEYMAP.map((a) => [a.id, a.combo])) as Bindings;
}

// ── ① 조합 ──────────────────────────────────────────────────────────────────

/** 조합 표기: `Mod+Alt+Shift+<키>`. 조합자는 **이 순서**로만 적는다(우리가 만드는 값이다).
 *  `<키>`는 `e.key` 그대로고 글자만 소문자다 — 그래서 `+` 자체도 키가 될 수 있다. */
type Combo = { mod: boolean; alt: boolean; shift: boolean; key: string };

function parseCombo(combo: string): Combo {
  let rest = combo;
  const take = (m: string) => {
    const has = rest.startsWith(m + "+");
    if (has) rest = rest.slice(m.length + 1);
    return has;
  };
  return { mod: take("Mod"), alt: take("Alt"), shift: take("Shift"), key: normalizeKey(rest) };
}

/** `e.key` → 조합에 적는 키. 글자는 대소문자를 지운다(Shift로 갈리지 않는다),
 *  공백은 이름으로 적는다(JSON에 `" "`가 들어가면 사람이 못 읽는다). */
export function normalizeKey(key: string): string {
  if (key === " ") return "Space";
  return key.length === 1 ? key.toLowerCase() : key;
}

/** DOM `KeyboardEvent`가 그대로 들어맞는 최소 모양. React 합성 이벤트는 `isComposing`이
 *  없으므로 `e.nativeEvent`를 넘긴다. */
export type KeyLike = {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  isComposing?: boolean;
};

/** **`isComposing`이면 무조건 false.** 한글 조합 중의 `Enter`는 글자를 확정하는 키지
 *  우리 키가 아니다 — 이 한 줄이 없으면 참견 칸에서 받침을 칠 때마다 글이 날아간다.
 *
 *  ponytail: `Shift`는 **있으라고 할 때만** 본다(없음은 안 따진다). `?`는 `Shift+/`로 치지만
 *  `e.key`가 이미 `?`라 아래를 뒤집으면 §0-6 기본키 하나가 영영 안 듣는다. */
export function matchCombo(e: KeyLike, combo: string): boolean {
  if (e.isComposing) return false;
  const c = parseCombo(combo);
  if (!c.key) return false;
  if (c.mod !== (e.metaKey || e.ctrlKey)) return false;
  if (c.alt !== e.altKey) return false;
  if (c.shift && !e.shiftKey) return false;
  return normalizeKey(e.key) === c.key;
}

/** 지금 화면을 떠나는 액션. **글 쓰는 중이면 안 듣는다** — 조합에 `Mod`가 있어도 그렇다.
 *  `⌘B`가 참견 칸에서 듣는 순간 쓰던 글이 사라진다(§0-6 `언제 안 듣는가`). 나머지 여섯은
 *  팔레트·다이얼로그·찾기 바로 이 화면 **위에** 뜨거나 칸 안에서 쓰는 키라 글이 남는다. */
const LEAVES_SCREEN = new Set<ActionId>(["nav.board", "nav.workers"]);

/** **전역 핸들러(window)가 들어야 하는가** — 매칭 + 글 쓰는 중 가드(§0-6 `언제 안 듣는가`).
 *  판정은 **`Mod`가 없거나 화면을 떠나는 액션이면 안 듣는다**로, 항이 둘인 것이 요건이다:
 *  기본값이 전부 `Mod` 조합이라 앞 항만으로는 아무도 안 막고, 뒤 항만 두면 `board.new`를
 *  `n`으로 되돌린 사람이 검색 칸에 `n`을 치는 순간 발행 다이얼로그가 열린다.
 *
 *  **캡처 중(키 지정)에 죽이는 자리는 여기가 아니다** — 캡처 상자의 `stopPropagation`이
 *  이벤트를 window까지 안 보낸다(`settings-dialog.tsx`). 여기에 플래그를 또 두면 같은 사실이
 *  두 곳에 있다(실측: `c7fc6ba5`이 `b`·`w`·`?`로 캡처 상자 위에서 확인했다).
 *
 *  `typing`(이벤트가 입력칸 안에서 났나)은 호출자가 `closest` 한 줄로 판정해 넘긴다. DOM을
 *  여기 들이지 않으려는 것이다 — 이 파일은 `node --test`가 그냥 읽는다(AGENTS.md §검증).
 *
 *  조합자 표기 순서가 `Mod+…`로 고정이라(위 `parseCombo`) 접두 비교로 충분하다. */
export function shouldFire(
  e: KeyLike,
  action: ActionId,
  combo: string,
  typing: boolean,
): boolean {
  if (typing && (!combo.startsWith("Mod+") || LEAVES_SCREEN.has(action))) return false;
  return matchCombo(e, combo);
}

/** 조합자 그 자체. **캡처 상자와 `validateBinding`이 같은 목록을 본다** — 상자는 "아직 누르는
 *  중"으로 흘려보내고(⌘을 먼저 누르는 사이 거절 문구가 번쩍이면 안 된다) 검증은 거절한다. */
export const MODIFIER_KEYS = new Set(["Meta", "Control", "Shift", "Alt"]);

/** 누른 키 → **저장형 조합**. `parseCombo`의 역이고 조합자 순서를 여기서 정한다.
 *
 *  **서버가 이 함수를 부른다.** 캡처 상자가 조합 문자열을 조립해 보내면 서버 액션이 받는 것이
 *  임의 문자열이 되고, 그대로 `keymap.json`에 들어간다 — 사람이 누른 키에서 값이 나오는 길은
 *  이 한 줄뿐이다(신뢰 경계).
 *
 *  **글자 키의 `Shift`는 안 적는다.** `Shift+/`는 `e.key`가 이미 `?`라 또 적으면 `?`와
 *  `Shift+?`가 서로 다른 값이 되고, 같은 물리 키인데 `validateBinding`이 충돌을 못 잡는다.
 *  이름 있는 키(`Enter`·`ArrowUp`·`Space`)만 적는다 — `matchCombo`가 `Shift`를 "있으라고 할
 *  때만" 보는 것과 짝이다. */
export function comboOf(e: KeyLike): string {
  const key = normalizeKey(e.key);
  const shift = e.shiftKey && key.length > 1;
  return `${e.metaKey || e.ctrlKey ? "Mod+" : ""}${e.altKey ? "Alt+" : ""}${shift ? "Shift+" : ""}${key}`;
}

const KEY_GLYPH: Record<string, string> = {
  Enter: "↵",
  Space: "␣",
  Escape: "Esc",
  Tab: "⇥",
  Backspace: "⌫",
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
};

/** **화면에 키를 적는 코드는 이 함수만 쓴다.** 맥이 아닌 데서도 `Mod`는 `⌘`으로 적는다 —
 *  `matchCombo`가 `ctrlKey`를 같이 받는 것과 짝이고, 지금 기본으로 잡혀 있는 `⌘K`·`⌘↵`가 그 선례다
 *  (`session-stream.tsx:313`). 조합자 순서는 맥 관례(`⌥⇧⌘`)다. */
export function formatCombo(combo: string): string {
  const c = parseCombo(combo);
  const key = KEY_GLYPH[c.key] ?? (c.key.length === 1 ? c.key.toUpperCase() : c.key);
  return `${c.alt ? "⌥" : ""}${c.shift ? "⇧" : ""}${c.mod ? "⌘" : ""}${key}`;
}

// ── ② 검증 ──────────────────────────────────────────────────────────────────

export type BindingError = {
  /** 화면에 그대로 뜨는 사유 (§비주얼 §22 ③) */
  reason: string;
  /** 충돌일 때 **상대 액션의 id**. 화면이 이 값으로 이름·줄을 찾는다 */
  conflict?: ActionId;
};

/** 받침이 있으면 `과`. **한글 음절로 안 끝나면 조사를 안 붙인다** — 영어 이름(`Send`)에
 *  받침 계산을 돌리면 아무 글자에나 `과`가 붙는다(음수 나머지가 0이 아니다). */
const wa = (s: string) => {
  const i = s.charCodeAt(s.length - 1) - 0xac00;
  return i < 0 || i > 11171 ? "" : i % 28 ? "과" : "와";
};

/** 못 쓰는 키를 거르고 겹치는 액션을 찾는다. `null`이면 지정해도 된다.
 *
 *  어디서 듣는 키인지를 보지 않는 것은 의도다 — 보드에서만 듣는 키라도 같은 조합이 둘이면
 *  목록에서 어느 쪽이 이기는지 사람이 읽을 수 없다. 큐 하나에 액션 8개다. */
export function validateBinding(
  bindings: Bindings,
  actionId: ActionId,
  combo: string,
  locale: Locale = DEFAULT_LOCALE,
): BindingError | null {
  const c = parseCombo(combo);
  if (!c.key || MODIFIER_KEYS.has(c.key)) {
    return { reason: t(locale, "settings.keymap.reject.modifierOnly") };
  }
  if (c.key === "Escape") return { reason: t(locale, "settings.keymap.reject.escape") };
  if (c.key === "Tab") return { reason: t(locale, "settings.keymap.reject.tab") };
  if (!c.mod && (c.key === "Enter" || c.key === "Space")) {
    return { reason: t(locale, "settings.keymap.reject.needsMod") };
  }
  if (SURFACE_COMBOS.includes(combo)) {
    return { reason: t(locale, "settings.keymap.reject.surface") };
  }
  if (combo === DRAWER_COMBO) return { reason: t(locale, "settings.keymap.reject.drawer") };
  if (combo === FAB_COMBO) return { reason: t(locale, "settings.keymap.reject.fab") };
  for (const a of DEFAULT_KEYMAP) {
    if (a.id !== actionId && bindings[a.id] === combo) {
      // 두 로케일이 같은 어순이다 — 이름이 앞에 뜨고 술어가 뒤다(`보내기와 겹칩니다.` ·
      // `Send already uses this key.`). 그래서 접두 조각이 없다.
      const name = actionName(locale, a.id);
      return {
        conflict: a.id,
        reason: `${name}${wa(name)} ${t(locale, "settings.keymap.reject.conflictSuffix")}`,
      };
    }
  }
  return null;
}
