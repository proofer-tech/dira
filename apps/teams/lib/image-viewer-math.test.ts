import { test } from "node:test";
import assert from "node:assert";
import { fitScale, formatBytes, formatLabel, metaLine, stepZoom } from "./image-viewer-math.ts";

test("formatBytes 반올림", () => {
  assert.equal(formatBytes(500), "500 B");
  assert.equal(formatBytes(78 * 1024 + 100), "78 KB");
  assert.equal(formatBytes(1.2 * 1024 * 1024), "1.2 MB");
});
test("metaLine 빠진 칸은 뺀다", () => {
  assert.equal(metaLine({ format: "png", width: 1006, height: 455, bytes: 78 * 1024 }), "PNG · 1006 × 455 · 78 KB");
  assert.equal(metaLine({ format: "PNG", width: 10, height: 5 }), "PNG · 10 × 5");
  assert.equal(metaLine({}), "");
});
test("formatLabel 확장자 우선, 없으면 MIME", () => {
  assert.equal(formatLabel("a.png", "image/jpeg"), "PNG");
  assert.equal(formatLabel("image 1", "image/svg+xml"), "SVG");
  assert.equal(formatLabel("image 1"), undefined);
});
test("fitScale 키우지 않는다", () => {
  assert.equal(fitScale(1000, 1000, 500, 500), 1);
  assert.equal(fitScale(500, 1000, 1000, 1000), 0.5);
  assert.equal(fitScale(1000, 250, 1000, 1000), 0.25);
});
test("stepZoom 단계 사이와 끝", () => {
  assert.equal(stepZoom(0.6, 1), 0.75);
  assert.equal(stepZoom(0.6, -1), 0.5);
  assert.equal(stepZoom(1, 1), 1.5);
  assert.equal(stepZoom(4, 1), 4);
  assert.equal(stepZoom(0.25, -1), 0.25);
  assert.equal(stepZoom(0.1, 1), 0.25);
});
