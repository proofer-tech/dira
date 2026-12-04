import { strict as assert } from "node:assert";
import test from "node:test";
import { bellNavigateTo, firstProjectId } from "./bell-open.ts";

const O = "http://localhost:4000";
test("프로젝트 화면이면 이동하지 않는다", () => {
  assert.equal(bellNavigateTo(O, `${O}/p/dira`, "x"), null);
  assert.equal(bellNavigateTo(O, `${O}/p/dira/workers?a=1`, "x"), null);
});
test("루트나 다른 오리진이면 첫 프로젝트로 간다", () => {
  assert.equal(bellNavigateTo(O, `${O}/`, "dira"), `${O}/p/dira`);
  assert.equal(bellNavigateTo(O, `${O}/settings`, "a b"), `${O}/p/a%20b`);
  assert.equal(bellNavigateTo(O, `file:///boot.html`, "dira"), `${O}/p/dira`);
  assert.equal(bellNavigateTo(O, `http://evil.test/p/x`, "dira"), `${O}/p/dira`);
});
test("프로젝트가 없으면 이동하지 않는다", () => {
  assert.equal(bellNavigateTo(O, `${O}/`, null), null);
});
test("firstProjectId", () => {
  assert.equal(firstProjectId('{"projects":[{"id":"dira"}]}'), "dira");
  assert.equal(firstProjectId('{"projects":[]}'), null);
  assert.equal(firstProjectId("{"), null);
});
