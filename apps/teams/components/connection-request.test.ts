import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import test from "node:test";

// `connection-request.tsx`는 "use client" + 서버 액션을 끌고 와 import를 못 댄다(선례 `self-heal.test.ts`) - 소스 글자를 댄다.
// P611-1: 옛 `ApproveCard`와 워커 공유 `Alert`의 내용이 그대로 옮겨졌는지, 두 화면이 그것을 쓰는지 고정한다.
const s = readFileSync("components/connection-request.tsx", "utf8");
const settings = readFileSync("components/settings-dialog.tsx", "utf8");
const shareUi = readFileSync("components/share-ui.tsx", "utf8");

test("네 종류가 data-connect-request 표식을 단다", () => {
  assert.match(s, /data-connect-request=\{c\.kind\}/);
  assert.match(s, /data-connect-request="share"/);
  for (const k of ["mcp", "guest", "ema_setup", "share"]) assert.ok(s.includes(`"${k}"`), k);
});

test("손님 카드: 이름 고치기 - 범위 고르기 - 편집 경고가 전과 같다", () => {
  assert.match(s, /maxLength=\{40\}/);
  assert.match(s, /settings\.guest\.approve\.name/);
  assert.match(s, /\["view", "edit"\] as const/);
  assert.match(s, /scope === "edit" && <p data-setting="guest\.approve\.warn"[^>]*>\{t\("settings\.guest\.approve\.editWarn"\)\}/);
  assert.match(s, /decideMcpAction\(c\.id, "approve", guest \? \{ name, scope \} : undefined\)/);
});

test("워커 공유 카드: 경고문 - 실패 문구 - 승인 실패 메시지", () => {
  assert.match(s, /share\.card\.warning/);
  assert.match(s, /t\("share\.card\.failed"\)\} \{err\}/);
  assert.match(s, /setErr\(r\.ok \? "" : \(r\.message \?\? ""\)\)/);
  assert.match(s, /approveShareAction\(c\.conn_id\)/);
  assert.match(s, /denyShareAction\(c\.conn_id\)/);
});

test("설정과 워커 화면은 옛 카드를 지우고 이 컴포넌트를 쓴다", () => {
  assert.ok(!settings.includes("function ApproveCard"));
  assert.equal((settings.match(/<ConnectionRequestCard /g) ?? []).length, 2);
  assert.match(shareUi, /<ConnectionRequestCard key=\{c\.conn_id\} c=\{\{ \.\.\.c, kind: "share" \}\}/);
  assert.ok(!shareUi.includes('data-share="card"'));
});
