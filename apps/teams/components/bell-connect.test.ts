import { strict as assert } from "node:assert";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { readFileSync } from "node:fs";
import { listPending } from "../lib/tunnel.ts";
import { listPendingCards } from "../lib/share.ts";

// P611-2 종 ⑩. 레이아웃은 서버 컴포넌트라 import를 못 대므로 판정 입력(두 목록)은 실제로 부르고, 배선은 소스를 댄다.
const L = readFileSync("app/(app)/p/[project]/layout.tsx", "utf8");

test("두 목록이 비면 0건, 하나라도 차면 1건 이상이다(ⓘ 판정 입력)", () => {
  const d = mkdtempSync(path.join(tmpdir(), "bell-"));
  assert.equal(listPending(d).length + listPendingCards(d).length, 0);
  mkdirSync(path.join(d, "pending"));
  writeFileSync(path.join(d, "pending", "abc123.json"), JSON.stringify({ kind: "mcp", client_name: "x", created_at: new Date().toISOString() }));
  assert.equal(listPending(d).length, 1);
});

test("⑩은 connected를 안 걸고, 손님 보기(shell.settings 거짓)에서는 읽지 않으며, rows의 맨 앞이다", () => {
  assert.match(L, /connect: connectRequests\.length > 0,/);
  assert.match(L, /shell\.settings \? connectionRequests\(\) : \[\]/);
  const rows = L.slice(L.indexOf("  const rows = ["));
  assert.ok(rows.indexOf("alerts.connect &&") < rows.indexOf("alerts.offline &&"));
  assert.match(L, /data-bell=\{i === 0 && alerts\.connect \? "connect" : undefined\}/);
});

test("카드는 오름차순으로 합치고, 배지는 켜진 항목 개수이며, 받은 편지함에는 안 쌓인다", () => {
  assert.match(L, /rows\.sort\(\(a, b\) => a\.at\.localeCompare\(b\.at\)\)/);
  assert.match(L, /Object\.values\(alerts\)\.filter\(Boolean\)\.length/);
  assert.ok(!/readAlerts[^\n]*connect|connect[^\n]*readAlerts/.test(L));
});

test("종 안 결정은 router.refresh()이고 팝오버를 닫지 않는다", () => {
  const c = readFileSync("components/connection-request.tsx", "utf8");
  assert.match(c, /onDone=\{\(\) => router\.refresh\(\)\}/);
  assert.ok(!/setOpen|onOpenChange/.test(c));
});
