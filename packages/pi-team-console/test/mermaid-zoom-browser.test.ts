import assert from "node:assert/strict";
import test from "node:test";

// @ts-expect-error The browser modules are plain JavaScript without type declarations.
import { clampZoom, diagramFits, fitScale, zoomAnchor, zoomOffset } from "../web/mermaid-zoom.js";

test("fit stays within the bubble and height cap without upscaling small diagrams", () => {
	assert.equal(fitScale({ w: 1200, h: 100 }, 300, 400), .25);
	assert.equal(fitScale({ w: 400, h: 1200 }, 300, 400), 1 / 3);
	assert.equal(fitScale({ w: 40, h: 50 }, 300, 400), 1);
});

test("expand fits the actual pane, and compact fit also yields if the composer takes most of the height", () => {
	const tall = { w: 350, h: 2400 };
	const { compact, tall: expanded, canExpand } = diagramFits(tall, 280, 740, 510);
	assert.equal(canExpand, true);
	assert.ok(Math.abs(compact * tall.h - 407) < 1e-9);
	assert.ok(Math.abs(expanded * tall.h - 510) < 1e-9);
	assert.deepEqual(diagramFits(tall, 280, 740, 240), { compact: .1, tall: .1, canExpand: false });
	assert.deepEqual(diagramFits({ w: 1200, h: 300 }, 300, 740, 510), { compact: .25, tall: .25, canExpand: false });
	assert.deepEqual(diagramFits({ w: 100, h: 100 }, 300, 740, 510), { compact: 1, tall: 1, canExpand: false });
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
