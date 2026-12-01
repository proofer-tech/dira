import test from "node:test";
import assert from "node:assert/strict";
import { sharingText } from "./hosting.ts";

test("터널이 떠 있으면 글자는 공유중, 툴팁은 손님 수와 링크", () => {
  const r = sharingText("ko", { tunnelUp: true, link: "https://x.test/p/a", guests: 2 });
  assert.equal(r.text, "공유중");
  assert.equal(r.title, "승인된 손님 2명\nhttps://x.test/p/a");
});
test("터널이 없으면 연결 중과 starting 문구", () => {
  const r = sharingText("ko", { tunnelUp: false, link: null, guests: 0 });
  assert.equal(r.text, "공유중 - 연결 중");
  assert.equal(r.title.split("\n")[1], "연결을 여는 중입니다. 잠시 뒤 주소가 나타납니다");
});
test("영어", () => {
  assert.equal(sharingText("en", { tunnelUp: true, link: "u", guests: 1 }).text, "Sharing");
  assert.equal(sharingText("en", { tunnelUp: false, link: null, guests: 1 }).text, "Sharing - connecting");
});
