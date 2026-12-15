import { test } from "node:test";
import assert from "node:assert";
import { checkNotify } from "./notify-targets.ts";
import { ticketText } from "./ticket-text.ts";

test("알림 대상 검사: 정상 - 반려 - 빈 값", () => {
  assert.deepStrictEqual(checkNotify("trigger:trig_abc12345").targets, ["trigger:trig_abc12345"]);
  assert.deepStrictEqual(checkNotify("trigger:trig_a\nwebhook:https://e.com/h\n\n").targets.length, 2);
  assert.ok(!checkNotify("webhook:http://localhost:8080/h").error);
  assert.ok(!checkNotify("webhook:http://127.0.0.1/h").error);
  assert.deepStrictEqual(checkNotify("").targets, []);
  for (const bad of ["ftp://x", "webhook:http://example.com/h", "trigger:abc", "trigger:trig_", "webhook:nope", "webhook:https://a b"]) {
    assert.ok(checkNotify(bad).error, bad);
  }
  assert.strictEqual(checkNotify("a\nb\nc\nd\ne").error?.key, "ticket.notify.errTooMany");
  assert.ok(!checkNotify("trigger:trig_1\ntrigger:trig_2\ntrigger:trig_3\ntrigger:trig_4").error);
});

test("ticketText: notify는 공백으로 이은 한 줄이고 비면 줄이 없다", () => {
  const base = { hash: "abcd1234", title: "t", kind: "", persona: "", squad: "", epic: "", req: false, priority: 3, duedate: "", deps: [], content: "x" };
  assert.match(ticketText({ ...base, notify: ["trigger:trig_a", "trigger:trig_b"] }), /\nnotify: trigger:trig_a trigger:trig_b\n/);
  assert.doesNotMatch(ticketText(base), /notify:/);
  assert.doesNotMatch(ticketText({ ...base, notify: [] }), /notify:/);
});
