import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import test from "node:test";

// `home-ui.tsx`는 next/CSS를 끌고 오는 클라이언트 컴포넌트라 import를 못 댄다
// (선례 `sidebar.test.ts` · `workers-ui.test.ts`) — 그래서 소스 글자를 댄다.
const s = readFileSync("components/home-ui.tsx", "utf8");

// §11-10 결정 2: 활성 탭이 창의 값이 되고 `home-sessions.json`에서 빠졌다 — 표식을 옮기는
// 왕복(`focusTabAction`)이 통째로 걷혔다. `selectTab`은 이제 로컬 `setActiveTab` 하나로
// 표식을 옮긴다(서버 왕복 없이).
const selA = s.indexOf("const selectTab = async (tab: Tab) => {");
const selB = s.indexOf("\n  };", selA);
assert.ok(selA >= 0 && selB > selA, "home-ui.tsx: selectTab 구간을 못 찾았다");
const selBody = s.slice(selA, selB);

test("selectTab — focusTabAction 없이 setActiveTab(tab.id)로 표식을 옮긴다", () => {
  assert.ok(!s.includes("focusTabAction"), "focusTabAction이 걷혔어야 한다(§11-10 결정 2 — 서버 왕복 0회)");
  assert.ok(selBody.startsWith("const selectTab = async (tab: Tab) => {\n    setActiveTab(tab.id);"), "selectTab 진입 즉시 로컬로 표식부터 옮겨야 한다");
});

test("selectTab — chat 탭이 이미 home.current이면 스레드 왕복(switchHome) 없이 return한다", () => {
  const alreadyCurrent = selBody.slice(selBody.indexOf("tab.id === home.current"));
  const nextReturn = alreadyCurrent.indexOf("return;");
  const switchCall = alreadyCurrent.indexOf("switchHome");
  assert.ok(nextReturn >= 0 && (switchCall === -1 || switchCall > nextReturn), "이미 로드된 대화 탭을 다시 눌러도 switchHome 없이 return해야 한다 — 표식은 위에서 이미 옮겼다");
});

// §11-10 결정 3: 탭을 닫은 뒤의 이월도 창이 계산한다 — closeTab 자신은 표식·표면을 더 안
// 만지고, `home.tabs`가 바뀔 때마다 도는 탭 이월 이펙트 하나가 이 창이 닫았든 다른 창이
// 닫았든 같은 통로로 mostRecentTab + surfaceForTab을 적용한다.
const closeA = s.indexOf("const closeTab = async (tab: Tab) => {");
const closeB = s.indexOf("\n  };", closeA);
assert.ok(closeA >= 0 && closeB > closeA, "home-ui.tsx: closeTab 구간을 못 찾았다");
const closeBody = s.slice(closeA, closeB);

test("closeTab — activeTab·surface를 직접 안 건드린다(이월은 이펙트가 맡는다)", () => {
  assert.ok(!closeBody.includes("setActiveTab") && !closeBody.includes("setSurface"), "closeTab이 표식·표면을 직접 옮기면 다른 창이 닫은 탭과 다른 통로가 생긴다");
});

const carryA = s.indexOf("useEffect(() => {\n    const firstRun = !landedOnceRef.current;");
assert.ok(carryA >= 0, "home-ui.tsx: 탭 이월 이펙트를 못 찾았다");
const carryB = s.indexOf("}, [home.tabs]);", carryA);
const carryBody = s.slice(carryA, carryB);

test("탭 이월 이펙트 — 활성 탭이 목록에 남아 있으면(안 닫혔다) 그대로 둔다", () => {
  assert.ok(carryBody.includes("home.tabs.some((t) => t.id === activeTab)) return;"), "활성 탭이 살아 있는데도 매번 이월하면 배경 탭 변화에 표식이 흔들린다");
});

test("탭 이월 이펙트 — mostRecentTab + surfaceForTab으로 옮기고, landed가 chat이면 switchHome도 잇는다", () => {
  assert.ok(carryBody.includes("mostRecentTab(home.tabs)"), "남은 탭 중 가장 최근 본 것으로 이월해야 한다(§11-8 결정 1)");
  assert.ok(carryBody.includes("setSurface(surfaceForTab(landed))"), "표면도 이월한 탭 종류로 맞춰야 한다");
  assert.ok(carryBody.includes('landed?.kind === "chat"') && carryBody.includes("switchHome(project, landed.id)"), "이월한 탭이 chat이면 몸통도 그 대화로 이어야 한다(§11-9 계약)");
});

// 티켓 9b9fe760(요구 cdb7ebfd, P422-1): 탭이 하나라도 있으면서 활성 탭이 `null`인 판은 둘로
// 갈린다 — 창을 방금 열어 저장된 활성 탭이 없는 판(이월해야 한다)과, 사람이 `changeSurface`로
// 빈 표면을 골라 스스로 `null`로 내린 판(이월하면 안 된다). `landedOnceRef`가 그 둘을 가른다.

test("탭 이월 이펙트 — 첫 실행은 배치의 이전 활성 탭보다 저장 탭을 먼저 고른다(세션에서 보기)", () => {
  assert.ok(carryBody.includes("const stored = firstRun ? initialActiveTab(project, home.tabs) : null;"), "첫 실행의 activeTab은 복원 전 null이라 저장 탭을 직접 읽어야 한다");
  assert.ok(carryBody.includes("const landedId = stored ?? "), "저장 탭이 초점 칸의 활성 탭 - mostRecentTab보다 앞서야 한다");
});

test("탭 이월 이펙트 — 주소가 표면을 지정한 첫 실행은 덮지 않는다(P535 결정 1)", () => {
  const guard = carryBody.indexOf("if (firstRun && surfaceFromQuery(window.location.search) !== null) return;");
  assert.ok(guard >= 0 && guard < carryBody.indexOf("setSurface("), "?surface=commands로 들어온 첫 실행에서 표면을 바꾸면 안 된다");
});

test("탭 이월 이펙트 — 사람이 고른 빈 표면(activeTab === null, 두 번째 판 이후)은 안 덮는다", () => {
  assert.ok(carryBody.includes("if (activeTab === null && !firstRun) return;"), "landedOnceRef가 이미 섰는데도 activeTab === null을 이월하면 사람이 고른 빈 표면이 다음 폴링에 튕겨 나간다");
  const guardIdx = carryBody.indexOf("if (activeTab === null && !firstRun) return;");
  const landedIdx = carryBody.indexOf("mostRecentTab(home.tabs)");
  assert.ok(guardIdx >= 0 && landedIdx > guardIdx, "이 가드가 mostRecentTab 계산보다 먼저 와야 이월을 막는다");
});

test("탭 이월 이펙트 — 창을 방금 열어 표식이 빈 판(첫 실행)은 종전대로 이월한다", () => {
  assert.ok(carryBody.includes("const firstRun = !landedOnceRef.current;"), "첫 실행 여부를 landedOnceRef로 기록해야 두 판을 가를 수 있다");
  assert.ok(carryBody.includes("landedOnceRef.current = true;"), "이펙트가 한 번이라도 돌면 그 뒤 판은 전부 '사람이 골랐다'로 봐야 한다");
  assert.ok(!carryBody.includes("if (activeTab === null && !firstRun) return;\n    if (activeTab === null && home.tabs.length === 0)"), "0개 가드보다 firstRun 가드가 먼저면 첫 실행에 탭이 없던 판까지 막혀 버린다");
});

// 티켓 b9c31c83(요구 `aa7e914a`, DESIGN.md §11-1 §개정): 살아 있는 pty는 `끊김`이 아니다.
// 표면을 떠났다 돌아오거나 라우트를 이탈/복귀하거나 새로고침해도, 죽었다고 확인 안 된 탭은
// 곧장 이어 붙어야 한다 — 종전에는 `surface !== "terminal"` effect가 `terminalConnected`를
// 매번 비워 "마운트 직후는 전부 끊김"으로 가정했다. 그 effect가 없다는 것과, 렌더 조건이
// "연결된 것만 이어 붙인다"에서 "죽은 것만 안내 화면"으로 뒤집힌 것을 소스로 고정한다.

test("표면을 나가도 터미널 연결 상태를 비우는 effect가 없다", () => {
  assert.ok(!s.includes('if (surface !== "terminal")'), '"살아 있는 pty는 끊김이 아니다"가 지기 전 effect가 다시 들어왔다 — 표면 이탈마다 전부 끊김으로 리셋한다');
});

const terminalSurfaceA = s.indexOf("function TerminalSurface(");
const terminalSurfaceB = s.indexOf("\n}\n", terminalSurfaceA);
assert.ok(terminalSurfaceA >= 0 && terminalSurfaceB > terminalSurfaceA, "home-ui.tsx: TerminalSurface 구간을 못 찾았다");
const terminalSurfaceBody = s.slice(terminalSurfaceA, terminalSurfaceB);

test("TerminalSurface — 렌더 조건이 죽은 집합에 없으면(기본 마운트) 이어 붙인다", () => {
  assert.ok(terminalSurfaceBody.includes("!disconnected.has(tab.id) ?"), "connected.has로 되돌아가면 마운트 직후(빈 집합)에 모든 탭이 끊김으로 뜬다 — §11-1 §개정이 뒤집은 렌더 조건이 아니다");
});

const terminalLeftPanelA = s.indexOf("function TerminalLeftPanel(");
const terminalLeftPanelB = s.indexOf("\n}\n", terminalLeftPanelA);
assert.ok(terminalLeftPanelA >= 0 && terminalLeftPanelB > terminalLeftPanelA, "home-ui.tsx: TerminalLeftPanel 구간을 못 찾았다");
const terminalLeftPanelBody = s.slice(terminalLeftPanelA, terminalLeftPanelB);

test("TerminalLeftPanel — 배지 판정이 죽은 집합(disconnected)과 서버 alive를 같이 본다", () => {
  assert.ok(/const isDisconnected = disconnected\.has\(tab\.id\) \|\| row\?\.\alive === false;/.test(terminalLeftPanelBody), "배지 판정이 우측 칸(TerminalSurface)과 같은 disconnected 집합을 안 쓰면 배지와 칸이 어긋난다");
});

// 티켓 89edaf95(요구 `9566dcda`, DESIGN.md 로드맵 P214 §어긋난 세 자리 — 스펙이 이긴다):
// `991bf4fe`가 홈 참견을 세우며 화면 문구 세 자리가 스펙과 어긋난 채로 닫혔다 — placeholder·
// `aria-label`이 `running`으로 안 갈리고, 기다리는 줄이 없고, 제출 버튼 낱말이 도는 동안
// `참견`으로 바뀌었다. 아래 넷이 그 자리를 스펙으로 되돌린 것을 고정한다.

test("placeholder·aria-label이 이 대화의 running(interjecting)으로 갈린다 — anyRunning이 아니다", () => {
  assert.ok(s.includes("const interjecting = running && !readOnly;"), "네 번째 모드의 출처가 running && !readOnly가 아니다");
  assert.ok(s.includes('aria-label={t(interjecting ? "home.interject" : "home.questionLabel")}'), "aria-label이 두 모드로 안 갈린다");
  assert.ok(s.includes('placeholder={t(interjecting ? "home.interjectPlaceholder" : "home.askPlaceholder")}'), "placeholder가 두 모드로 안 갈린다");
});

test("제출 버튼 낱말이 도는 동안에도 `보내기`다 — `starting`일 때만 `보내는 중`이 뜬다", () => {
  assert.ok(s.includes('{starting ? t("home.sending") : t("home.send")}'), "버튼 낱말이 busy(도는 동안)가 아니라 starting(자기 요청 in-flight)으로 갈려야 한다");
  assert.ok(!/\{busy \? t\("home\.interject"\)/.test(s), "버튼 낱말이 여전히 busy일 때 home.interject로 바뀐다 — §24가 무수정으로 정한 낱말이 아니다");
  assert.ok(s.includes("aria-disabled={empty || readOnly || pendingSchedule !== null || starting}"), "aria-disabled 셋째 문이 starting(자기 요청 in-flight)이 아니다");
});

// §7-7 결정 6이 결정 5의 문구·조건·자리를 그대로 두고 `참견하기` 버튼만 같은 그릇에 얹었다 —
// 그래서 아래는 더 이상 한 줄짜리 리터럴이 아니라 그 그릇(waitingFooterBody) 안을 본다.
const waitingFooterA = s.indexOf("{echoIsInterject && running && (");
assert.ok(waitingFooterA >= 0, "home-ui.tsx: 기다리는 줄 그릇을 못 찾았다");
const waitingFooterB = s.indexOf("\n                            )}", waitingFooterA);
const waitingFooterBody = s.slice(waitingFooterA, waitingFooterB);

test("기다리는 줄 — echoIsInterject && running일 때만 뜨고, 답 항목이 붙거나 중지되면(running이 거짓) 걷힌다", () => {
  assert.ok(s.includes("setEchoIsInterject(true);"), "interject()가 echoIsInterject를 안 세운다");
  assert.ok(s.includes("setEchoIsInterject(false);"), "run()이 echoIsInterject를 안 내린다 — 첫 질문의 echo가 참견으로 오인된다");
  assert.ok(waitingFooterBody.startsWith('{echoIsInterject && running && (\n                              <MessageFooter'), "기다리는 줄 조건이 echoIsInterject && running 하나가 아니다(§7-7 결정 5 무수정)");
  assert.ok(waitingFooterBody.includes('{t("home.waitingTurn")}'), "결정 5의 문구(home.waitingTurn)가 이 그릇 안에 없다");
});

test("참견하기 버튼 — 기다리는 줄과 같은 그릇 안, 같은 조건에서만 뜬다(§7-7 결정 6)", () => {
  assert.ok(waitingFooterBody.includes('<Button variant="ghost" size="xs" onClick={interjectNow}>'), "버튼이 중지와 같은 xs · ghost가 아니거나 interjectNow를 안 부른다");
  assert.ok(waitingFooterBody.includes('{t("home.interjectNow")}'), "버튼 낱말이 home.interjectNow가 아니다");
});

test("run()이 echoIsInterject를 false로 세우는 자리가 anyRunning만 참인 경우와 안 갈린다", () => {
  const runA = s.indexOf("const run = async (question: string, paths: string[] = []) => {");
  const runB = s.indexOf("\n  };", runA);
  const runBody = s.slice(runA, runB);
  assert.ok(runBody.includes("setEcho(question);\n    setEchoIsInterject(false);"), "run()의 echo 다음 줄이 setEchoIsInterject(false)가 아니다 — anyRunning만 참이고 이 대화가 놀 때(run 경로) 기다리는 줄이 켜진다");
});

// 티켓 f7df9724(§7-7 결정 4): 대기 중인 참견의 붙드는 자리를 화면 state에서 서버로 옮긴다 -
// 프로젝트를 옮겼다 오거나 새로고침해도 `initial`(page.tsx의 `pollHome` 한 번)이 그 값을 데려온다.
test("echo, echoIsInterject의 씨앗이 `initial.pendingInterject`다 - 프로젝트를 옮겼다 오거나 새로고침해도 서버가 붙든 값을 그대로 받는다", () => {
  assert.ok(
    s.includes("const [echo, setEcho] = useState<string | null>(initial.pendingInterject);"),
    "echo의 초기값이 initial.pendingInterject가 아니다 - 리마운트에서 서버 값을 안 받는다",
  );
  assert.ok(
    s.includes("const [echoIsInterject, setEchoIsInterject] = useState(initial.pendingInterject !== null);"),
    "echoIsInterject의 초기값이 initial.pendingInterject 유무로 안 갈린다",
  );
});

test("apply()도 갈아탄 대화의 pendingInterject로 echo 씨앗을 다시 심는다 - 대화 전환도 같은 서버 붙듦을 탄다", () => {
  const applyA = s.indexOf("const apply = (c: HomeChunk) => {");
  const applyB = s.indexOf("\n  };", applyA);
  const applyBody = s.slice(applyA, applyB);
  assert.ok(applyBody.includes("setEcho(c.pendingInterject);"), "apply()가 echo를 무조건 null로 걷는다 - 그 대화가 붙들고 있던 참견을 놓친다");
  assert.ok(applyBody.includes("setEchoIsInterject(c.pendingInterject !== null);"), "apply()가 echoIsInterject를 안 맞춘다 - 기다리는 줄 조건이 어긋난다");
});

// 티켓 40f4318f(§P449 결정 1): 링크를 열면 홈이 이미 떠 있어도 c0ffee00 탭이 활성이 되고
// 표면이 browser로 바뀐다. openLink가 쏘는 LINK_TAB_EVENT를 이 창이 직접 듣는다.
const linkTabA = s.indexOf("useEffect(() => {\n    const onLinkTab = (e: Event) => {");
assert.ok(linkTabA >= 0, "home-ui.tsx: LINK_TAB_EVENT 이펙트를 못 찾았다");
const linkTabB = s.indexOf("}, [project]);", linkTabA);
const linkTabBody = s.slice(linkTabA, linkTabB);

test("LINK_TAB_EVENT 이펙트 — 다른 프로젝트에서 뜬 알림은 무시한다", () => {
  assert.ok(linkTabBody.includes("if (detail.projectId !== project) return;"), "projectId 가드가 없다 — 다른 프로젝트 탭에서 뜬 알림에도 이 창이 반응해 버린다");
});

test("LINK_TAB_EVENT 이펙트 — apply로 탭 목록을 먼저 반영한 뒤에만 활성 탭·표면을 옮긴다", () => {
  const applyIdx = linkTabBody.indexOf("apply(detail.chunk);");
  const activeIdx = linkTabBody.indexOf("setActiveTab(LINK_SLOT_HASH);");
  const surfaceIdx = linkTabBody.indexOf('setSurface("browser");');
  assert.ok(applyIdx >= 0 && activeIdx > applyIdx && surfaceIdx > activeIdx, "순서가 apply - setActiveTab - setSurface가 아니다 — 거꾸로면 탭 이월 이펙트가 아직 옛 목록을 보고 되돌린다(§P449 결정 1 §순서가 거꾸로면)");
});

test("LINK_TAB_EVENT 이펙트 — window 리스너를 등록·해제한다", () => {
  assert.ok(linkTabBody.includes("window.addEventListener(LINK_TAB_EVENT, onLinkTab);"), "리스너 등록이 없다");
  assert.ok(linkTabBody.includes("window.removeEventListener(LINK_TAB_EVENT, onLinkTab);"), "리스너 해제가 없다 — 언마운트 뒤에도 남으면 닫힌 창을 향해 상태를 갱신한다");
});

// §11-18 결정 1: 다른 체크아웃을 고르면 앞 status를 즉시 비워야 스켈레톤이 뜬다(§11-18 §실측
// 표 2행) - `다시 읽기`(refresh)는 반대로 종전 값을 두고 갈아 끼운다(§실측 표 3행).
const pickA = s.indexOf("const pick = (id: string) => {");
const pickB = s.indexOf("\n  };", pickA);
assert.ok(pickA >= 0 && pickB > pickA, "home-ui.tsx: pick 구간을 못 찾았다");
const pickBody = s.slice(pickA, pickB);

const refreshA = s.indexOf("const refresh = async () => {");
const refreshB = s.indexOf("\n  };", refreshA);
assert.ok(refreshA >= 0 && refreshB > refreshA, "home-ui.tsx: refresh 구간을 못 찾았다");
const refreshBody = s.slice(refreshA, refreshB);

test("pick() — 체크아웃을 갈면 setStatus(null)로 앞 status를 비운다(§11-18 결정 1) — 그래야 브랜치 줄 아래가 스켈레톤으로 간다", () => {
  assert.ok(pickBody.includes("setStatus(null);"), "pick()이 status를 안 비운다 - 앞 체크아웃의 브랜치·파일 줄이 그대로 남는다");
});

test("refresh() — 재조회 시작 전에 status를 안 비운다(§11-18 결정 1 3항) — 같은 체크아웃 재조회는 스켈레톤 없이 종전 값을 두고 갈아 끼운다", () => {
  // 유일한 예외는 갈 곳이 아예 없어진 뒤(`else setStatus(null)`)다 - 이건 스켈레톤이 아니라
  // 빈 상태로 가는 게 맞다. 문제는 fetch 전에 미리 비우는 것이라, `await scmCheckouts` 앞에는
  // setStatus(null)이 없어야 한다.
  const beforeFetch = refreshBody.slice(0, refreshBody.indexOf("await scmCheckouts"));
  assert.ok(!beforeFetch.includes("setStatus(null)"), "refresh()가 fetch 전에 status를 비우면 `다시 읽기`를 누를 때마다 스켈레톤이 깜빡인다");
});

// §11-18 결정 3: 커밋 메시지 칸은 성공했을 때만 비운다 - 실패하면 적은 글이 남는다(수용조건 6).
const commitA = s.indexOf("const commit = () => {");
const commitB = s.indexOf("\n  };", commitA);
assert.ok(commitA >= 0 && commitB > commitA, "home-ui.tsx: commit 구간을 못 찾았다");
const commitBody = s.slice(commitA, commitB);

test("commit() — setMessage(\"\")가 run의 onSuccess로만 들어간다 — 실패해도 무조건 지우던 종전 버그가 없다", () => {
  assert.ok(
    commitBody.includes('const clear = () => setMessage("")'),
    "commit()이 성공 콜백 자리에서 메시지를 안 비운다",
  );
  const unconditionalClear = /\n\s*setMessage\(""\);\s*\n/.test(commitBody);
  assert.ok(!unconditionalClear, "commit()이 결과와 무관하게 setMessage(\"\")를 부른다 - 실패해도 적은 글이 사라진다(§11-18 결정 3 위반)");
});

// §11-18 결정 2: 파일 한 줄이 도는 동안만 그 줄이 흐려지고 옮기는 중... 라벨을 든다 - 다른 줄은
// 안 흔들린다. isBusyPath가 그 판정을 쥔다.
const isBusyPathA = s.indexOf("function isBusyPath(");
const isBusyPathB = s.indexOf("\n}", isBusyPathA) + 2;
assert.ok(isBusyPathA >= 0, "home-ui.tsx: isBusyPath를 못 찾았다");
// 타입 주석을 지운 몸통만 돌린다 - `new Function`은 순수 JS라 TS 타입 표기(`: ScmBusy` 등)를 못 삼킨다.
const isBusyPathJs = s
  .slice(isBusyPathA, isBusyPathB)
  .replace("function isBusyPath(busy: ScmBusy, path: string): boolean {", "function isBusyPath(busy, path) {");
const isBusyPath = new Function(`${isBusyPathJs}\nreturn isBusyPath;`)();

test("isBusyPath — busy가 그 줄의 path를 실은 { path }일 때만 참이다", () => {
  assert.strictEqual(isBusyPath(null, "a.ts"), false);
  assert.strictEqual(isBusyPath("push", "a.ts"), false);
  assert.strictEqual(isBusyPath({ path: "a.ts" }, "a.ts"), true);
  assert.strictEqual(isBusyPath({ path: "a.ts" }, "b.ts"), false);
});

// §11-19 결정 1·2: `⌘1`~`⌘6`이 홈 좌측 표면을 고른다. 캡처 단계 + preventDefault·stopPropagation이
// 없으면 터미널에 포커스가 있을 때 xterm이 먼저 받아 pty로 제어 문자가 샌다(결정 2).
const surfaceKeyA = s.indexOf("useEffect(() => {\n    const onKey = (e: KeyboardEvent) => {");
assert.ok(surfaceKeyA >= 0, "home-ui.tsx: 표면 이동 keydown 이펙트를 못 찾았다");
const surfaceKeyB = s.indexOf("\n  });", surfaceKeyA);
const surfaceKeyBody = s.slice(surfaceKeyA, surfaceKeyB);

test("표면 이동 keydown 이펙트 — SURFACE_COMBOS와 matchCombo로 SURFACES 인덱스를 찾는다", () => {
  assert.ok(surfaceKeyBody.includes("SURFACE_COMBOS.findIndex((combo) => matchCombo(e, combo));"), "SURFACE_COMBOS·matchCombo로 매칭하지 않는다 — 표기와 매칭이 하드코딩으로 갈리면 값이 둘로 산다");
  assert.ok(surfaceKeyBody.includes("changeSurface(SURFACES[i].id);"), "찾은 인덱스로 changeSurface를 부르지 않는다");
});

test("표면 이동 keydown 이펙트 — preventDefault·stopPropagation을 캡처 단계에서 건다", () => {
  assert.ok(surfaceKeyBody.includes("e.preventDefault();") && surfaceKeyBody.includes("e.stopPropagation();"), "브라우저·xterm 기본 동작을 안 막는다");
  assert.ok(surfaceKeyBody.includes('window.addEventListener("keydown", onKey, { capture: true });'), "캡처 단계로 안 걸면 터미널(xterm)이 이벤트를 먼저 가져가 pty로 샌다(§11-19 결정 2)");
  assert.ok(surfaceKeyBody.includes('window.removeEventListener("keydown", onKey, { capture: true });'), "해제도 같은 capture 옵션이어야 리스너가 실제로 떨어진다");
});

test("표면 이동 keydown 이펙트 — 글 쓰는 중 가드(isTyping)가 없다(화면을 안 떠나는 액션이라 §0-6 대상이 아니다)", () => {
  assert.ok(!surfaceKeyBody.includes("isTyping"), "isTyping 가드를 걸면 프롬프트 칸에 쓰는 중 `⌘3`이 안 듣는다(§11-19 결정 2)");
});

const tooltipA = s.indexOf('{SURFACES.map(({ id, labelKey, icon: Icon }, i) => {');
assert.ok(tooltipA >= 0, "home-ui.tsx: 표면 버튼 목록 렌더를 못 찾았다");
const tooltipB = s.indexOf("})}", tooltipA);
const tooltipBody = s.slice(tooltipA, tooltipB);

test("표면 버튼 툴팁 — SURFACE_COMBOS[i]를 formatCombo로 그려 이름 옆에 붙인다", () => {
  assert.ok(tooltipBody.includes("formatCombo(SURFACE_COMBOS[i])"), "툴팁이 키를 하드코딩 없이 formatCombo·SURFACE_COMBOS에서 내지 않는다(§0-6 — 표기를 하드코딩한 문자열은 남기지 않는다)");
});

// §7-7 결정 6: `참견하기`는 이미 있는 두 부품(`stop`·`run`)의 합이다. 곧장 `run`을 안 부르는
// 것은 자식이 아직 안 죽었으면 그 글이 죽어가는 stdin으로 조용히 삼켜지기 때문이다(startAsk의
// `existing` 갈래) — 그래서 poll 효과가 `stopped`를 보는 그 왕복까지 미룬다(아래 두 번째 test).
const interjectNowA = s.indexOf("const interjectNow = () => {");
const interjectNowB = s.indexOf("\n  };", interjectNowA);
assert.ok(interjectNowA >= 0 && interjectNowB > interjectNowA, "home-ui.tsx: interjectNow 구간을 못 찾았다");
const interjectNowBody = s.slice(interjectNowA, interjectNowB);

test("interjectNow — echo가 없거나 참견이 아니거나 안 도는 중이면 아무 일도 안 한다", () => {
  assert.ok(interjectNowBody.includes("if (!echo || !echoIsInterject || !running) return;"), "세 문이 다 있어야 한다 — 답이 없거나 보통 질문이거나 이미 끝난 대화에서 눌려도 안전해야 한다");
});

test("interjectNow — echo를 interjectResume.current에 옮긴 뒤 stop()을 부른다(곧장 run이 아니다)", () => {
  assert.ok(interjectNowBody.includes("interjectResume.current = echo;"), "붙드는 자리(interjectResume)로 echo를 옮기지 않는다 — stopAsk가 서버의 pendingInterject를 지우므로 화면이 먼저 붙들어야 한다");
  assert.ok(interjectNowBody.includes("void stop();"), "stop()을 안 부르면 도는 답이 안 끊긴다");
  assert.ok(!interjectNowBody.includes("run("), "이 함수 안에서 곧장 run을 부르면 죽어가는 자식의 stdin으로 새 질문이 삼켜질 수 있다(§계약)");
});

const stoppedResumeA = s.indexOf("if (r.stopped && interjectResume.current !== null) {");
assert.ok(stoppedResumeA >= 0, "home-ui.tsx: poll 효과의 stopped 이어잇기 구간을 못 찾았다");
const stoppedResumeB = s.indexOf("\n        }", stoppedResumeA);
const stoppedResumeBody = s.slice(stoppedResumeA, stoppedResumeB);

test("poll 효과 — r.stopped일 때만 interjectResume을 비우고 run(resumeText)를 부른다", () => {
  assert.ok(stoppedResumeBody.includes("const resumeText = interjectResume.current;"), "비우기 전에 값을 먼저 떠야 한다 — 순서를 바꾸면 null을 run에 넘긴다");
  assert.ok(stoppedResumeBody.includes("interjectResume.current = null;"), "다음 정지에 같은 글을 또 이어붙이면 안 된다 — 한 번 쓰면 비운다");
  assert.ok(stoppedResumeBody.includes("void run(resumeText);"), "비운 값이 아니라 뜬 사본(resumeText)으로 불러야 한다");
});

test("홈 스레드가 StreamTimerProvider로 timeout 타이머 칸을 얻는다 (f072187a)", () => {
  assert.match(s, /<StreamTimerProvider[\s\S]*?live: busy \|\| anyRunning[\s\S]*?<Bundle /);
});
