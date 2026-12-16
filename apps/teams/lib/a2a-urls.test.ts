import assert from "node:assert/strict";
import test from "node:test";
import { a2aBase, a2aCardUrls } from "./a2a-urls.ts";

test("a2aBase - 터널 켬이면 public_url, 끔이면 로컬, 둘 다 없으면 null", () => {
  assert.equal(a2aBase("https://x.example/mcp", "http://127.0.0.1:9/mcp"), "https://x.example");
  assert.equal(a2aBase(null, "http://127.0.0.1:9/mcp"), "http://127.0.0.1:9");
  assert.equal(a2aBase(null, null), null);
});

test("a2aCardUrls - 페르소나마다 결정 1 형식, 기준이 없으면 빈 목록", () => {
  assert.deepEqual(a2aCardUrls("https://x.example/", "dira", ["developer", "pm"]), [
    { persona: "developer", url: "https://x.example/a2a/dira/developer/.well-known/agent-card.json" },
    { persona: "pm", url: "https://x.example/a2a/dira/pm/.well-known/agent-card.json" },
  ]);
  assert.deepEqual(a2aCardUrls(null, "dira", ["pm"]), []);
});
