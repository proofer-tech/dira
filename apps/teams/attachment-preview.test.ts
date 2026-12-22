import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import test from "node:test";
import { ko, en } from "./lib/i18n.ts";
import { isImageAttachment } from "./lib/attachment-format.ts";

// 클라이언트 컴포넌트라 import를 못 댄다(`ticket-ui.test.ts`와 같은 관용) - 소스에서 갈래를 읽는다.
const s = readFileSync("components/attachment-preview.tsx", "utf8");
const v = readFileSync("components/image-viewer.tsx", "utf8"); // P642 - AttachmentImage가 여기로 옮겨졌다
const image = v.slice(v.indexOf("export function AttachmentImage"));
const preview = s.slice(s.indexOf("export function AttachmentPreview"));

test("P642 - 그림은 button 트리거 + 어두운 전체 화면 뷰어", () => {
  assert.ok(s.startsWith('"use client"') && v.startsWith('"use client"'));
  assert.match(s, /import \{ AttachmentImage \} from "@\/components\/image-viewer"/);
  assert.match(image, /<button type="button" className="cursor-zoom-in"/);
  assert.match(image, /showCloseButton=\{false\}/);
  const c = image.match(/<DialogContent[^>]*className="([^"]*)"/s)![1];
  for (const k of ["h-screen", "w-screen", "max-w-none", "sm:max-w-none", "rounded-none", "p-0", "bg-neutral-950"]) assert.ok(c.split(" ").includes(k), k);
  assert.match(v, /target="_blank"/); // 새 탭에서 열기가 뷰어 도구 줄에 남는다
});

test("P507 - 그림이 아닌 첨부와 svg는 새 탭 칩이다", () => {
  assert.match(preview, /<AttachmentImage /);
  assert.match(preview, /<a key=\{p\} href=\{href\} target="_blank" rel="noreferrer">\s*<Badge/);
  for (const n of ["a.png", "a.JPG", "a.webp"]) assert.ok(isImageAttachment(n));
  for (const n of ["a.svg", "a.pdf", "a.txt"]) assert.ok(!isImageAttachment(n));
});

test("P507 - 새 i18n 키가 ko-en에 있다", () => {
  for (const k of ["attachment.openPreview", "attachment.openInNewTab", "attachment.zoomIn", "attachment.zoomOut", "attachment.zoomReset", "attachment.fit", "attachment.actualSize", "attachment.fullscreen", "attachment.exitFullscreen", "attachment.copyImage", "attachment.copied", "attachment.copyFailed", "attachment.download", "attachment.close"]) {
    assert.ok(ko[k], `ko ${k}`);
    assert.ok(en[k], `en ${k}`);
  }
});
