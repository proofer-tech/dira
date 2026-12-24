import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import test from "node:test";

// project-switcher.tsx는 "use client"라 import를 못 댄다(선례 self-heal.test.ts) - 소스 글자를 댄다.
const s = readFileSync("components/project-switcher.tsx", "utf8");
const body = s.slice(s.indexOf("export function NotificationPopover("), s.indexOf("export function MarkFailuresReadButton"));

test("NotificationPopover는 window의 dira:bell-open을 받으면 열린다", () => {
  assert.match(body, /window\.addEventListener\("dira:bell-open", onOpen\)/);
  assert.match(body, /const onOpen = \(\) => setOpen\(true\)/);
  assert.match(body, /window\.removeEventListener\("dira:bell-open", onOpen\)/);
});

test("dira:settings-open-mcp 리스너는 남아 있다", () => {
  assert.match(readFileSync("components/settings-dialog.tsx", "utf8"), /dira:settings-open-mcp/);
});

test("dira:settings-open-engine: 대화상자가 받고 하단 바 버튼이 보낸다", () => {
  const d = readFileSync("components/settings-dialog.tsx", "utf8");
  assert.match(d, /OPEN_ENGINE_NODE_EVENT = "dira:settings-open-engine"/);
  assert.match(d, /window\.addEventListener\(OPEN_ENGINE_NODE_EVENT, onOpen\)/);
  assert.match(d, /onClick=\{\(\) => openEngineSettingsNode\(engine\)\}/);
  const l = readFileSync("app/(app)/p/[project]/layout.tsx", "utf8");
  assert.match(l, /canOpenSettings=\{shell\.settings\}/);
  assert.match(l, /<EngineNameButton engine=\{engine\}/);
});
