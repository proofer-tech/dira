import assert from "node:assert/strict";
import test from "node:test";
import { reviveUrl } from "./revive-url.ts";

const OLD = "http://127.0.0.1:3001";
const NEW = "http://127.0.0.1:4002";

test("앱 안 경로는 쿼리와 해시까지 새 오리진에 붙는다", () => {
  assert.equal(reviveUrl(NEW, `${OLD}/p/x/workers?a=1#h`, OLD), `${NEW}/p/x/workers?a=1#h`);
});
test("기억한 주소가 없으면 루트다", () => {
  assert.equal(reviveUrl(NEW, null, OLD), NEW);
});
test("앱 밖 주소면 루트다", () => {
  assert.equal(reviveUrl(NEW, "https://example.com/a", OLD), NEW);
  assert.equal(reviveUrl(NEW, "http://127.0.0.1:9999/a", OLD), NEW);
});
test("file: 부팅 셸이면 루트다", () => {
  assert.equal(reviveUrl(NEW, "file:///app/boot-shell.html?l=1", OLD), NEW);
});
test("망가진 주소면 루트다", () => {
  assert.equal(reviveUrl(NEW, "not a url", OLD), NEW);
});
