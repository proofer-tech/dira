import { test } from "node:test";
import assert from "node:assert";
import { isRunnableLang } from "./markdown-runnable.ts";

test("언어 없음과 셸 계열만 대상이다", () => {
  assert.equal(isRunnableLang(undefined), true);
  assert.equal(isRunnableLang(""), true);
  assert.equal(isRunnableLang("bash"), true);
  assert.equal(isRunnableLang("zsh"), true);
  assert.equal(isRunnableLang("console"), true);
  assert.equal(isRunnableLang("ts"), false);
  assert.equal(isRunnableLang("json"), false);
  assert.equal(isRunnableLang("autonomy"), false);
});
