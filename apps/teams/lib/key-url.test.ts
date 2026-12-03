import { test } from "node:test";
import assert from "node:assert";
import { keyUrl } from "./key-url.ts";

test("keyUrl: 토큰을 key 쿼리로 붙인다", () => {
  assert.strictEqual(keyUrl("https://x.example/mcp", "dts_abc"), "https://x.example/mcp?key=dts_abc");
});
test("keyUrl: 토큰은 URL 인코딩한다", () => {
  assert.strictEqual(keyUrl("https://x.example/mcp", "a b&c=d/+"), "https://x.example/mcp?key=a%20b%26c%3Dd%2F%2B");
});
