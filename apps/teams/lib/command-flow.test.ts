import assert from "node:assert/strict";
import { test } from "node:test";
import { cardStates, moveItem } from "./command-flow.ts";

test("cardStates", () => {
  assert.deepEqual(cardStates(3, 0, [1, 2, 3]), ["ok", "ok", "ok"]);
  assert.deepEqual(cardStates(3, 1, [1, 2]), ["ok", "fail", "skip"]);
  assert.deepEqual(cardStates(2, 1, []), ["skip", "skip"]);
  assert.equal(cardStates(2, null, [1]), null);
  assert.equal(cardStates(2, 0, undefined), null);
});

test("moveItem", () => {
  assert.deepEqual(moveItem(["a", "b", "c"], 0, 2), ["b", "c", "a"]);
  assert.deepEqual(moveItem(["a", "b", "c"], 2, 0), ["c", "a", "b"]);
  assert.deepEqual(moveItem(["a", "b"], 1, 1), ["a", "b"]);
  assert.deepEqual(moveItem(["a", "b"], 0, 5), ["a", "b"]);
});
