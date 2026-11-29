import { test } from "node:test";
import assert from "node:assert";
import { defaultImportTarget } from "./market-search.ts";

const projects = [{ id: "quiry" }, { id: "dira" }];

test("defaultImportTarget: 현재 프로젝트가 목록에 있으면 그것", () => {
  assert.strictEqual(defaultImportTarget(projects, "dira"), "dira");
});
test("defaultImportTarget: 목록에 없으면 첫 프로젝트", () => {
  assert.strictEqual(defaultImportTarget(projects, "ghost"), "quiry");
});
test("defaultImportTarget: 안 넘기면 첫 프로젝트, 빈 목록이면 빈 문자열", () => {
  assert.strictEqual(defaultImportTarget(projects), "quiry");
  assert.strictEqual(defaultImportTarget([]), "");
});
