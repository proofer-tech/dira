import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { TAURI_DOWNLOAD_URL, TAURI_NOTICE_ENABLED, tauriNoticeDue } from "./tauri-bridge.ts";

test("패키징된 앱에서 표식이 없을 때만 알린다", () => {
  assert.equal(tauriNoticeDue(true, false), TAURI_NOTICE_ENABLED);
  assert.equal(tauriNoticeDue(true, true), false);
  assert.equal(tauriNoticeDue(false, false), false);
});

test("링크는 https이고 기본 브라우저로 열린다", () => {
  assert.match(TAURI_DOWNLOAD_URL, /^https:\/\//);
  const src = readFileSync(new URL("./main.ts", import.meta.url), "utf8");
  assert.match(src, /tauriNoticeDue\(/);
  assert.match(src, /shell\.openExternal\(TAURI_DOWNLOAD_URL\)/);
});
