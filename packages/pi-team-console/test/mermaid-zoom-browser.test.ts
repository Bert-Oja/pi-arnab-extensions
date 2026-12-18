import assert from "node:assert/strict";
import test from "node:test";

// @ts-expect-error The browser modules are plain JavaScript without type declarations.
import { clampZoom, compactHeight, fitScale, zoomAnchor, zoomLabel, zoomOffset } from "../web/mermaid-zoom.js";

test("fit stays within the bubble and height cap without upscaling small diagrams", () => {
	assert.equal(fitScale({ w: 1200, h: 100 }, 300, 400), .25);
	assert.equal(fitScale({ w: 400, h: 1200 }, 300, 400), 1 / 3);
	assert.equal(fitScale({ w: 40, h: 50 }, 300, 400), 1);
});

test("modal Fit enlarges small diagrams and respects both dimensions of the modal", () => {
	assert.equal(fitScale({ w: 100, h: 100 }, 320, 600, true), 3.2);
	assert.equal(fitScale({ w: 100, h: 100 }, 800, 400, true), 4);
	assert.equal(fitScale({ w: 350, h: 2400 }, 900, 600, true), .25);
	assert.equal(compactHeight(740, 510), 407.00000000000006);
	assert.equal(compactHeight(1000, 510), 480);
	assert.equal(compactHeight(740, 240), 240);
});

test("modal zoom readout uses Fit-relative multipliers without trailing zeros", () => {
	assert.equal(zoomLabel(1), "1×");
	assert.equal(zoomLabel(1.5), "1.5×");
	assert.equal(zoomLabel(3.375), "3.38×");
	assert.equal(zoomLabel(5), "5×");
});

test("pinching keeps the diagram point under the moving midpoint", () => {
	const anchor = zoomAnchor({ x: 80, y: 40 }, { x: 50, y: 30 }, 2);
	assert.deepEqual(anchor, { x: 65, y: 35 });
	const point = { x: 70, y: 32 };
	const offset = zoomOffset(anchor, point, 3);
	assert.deepEqual(offset, { x: 125, y: 73 });
	assert.deepEqual(zoomAnchor(offset, point, 3), anchor);
	assert.deepEqual([clampZoom(0.5), clampZoom(2), clampZoom(100)], [1, 2, 5]);
});
