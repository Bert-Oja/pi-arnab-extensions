// A dedicated worker: Mermaid v13 renders without the DOM. The hub gives this
// script its own CSP (no network requests other than loading same-origin code).
importScripts("./vendor/mermaid.min.js");

const MAX_SOURCE = 8_000;
const MAX_SVG = 256_000;
mermaid.initialize({
	startOnLoad: false,
	deterministic: true,
	theme: "neutral",
	securityLevel: "strict",
	htmlLabels: false,
	linkSchemes: [],
	limits: { maxSourceLength: MAX_SOURCE, maxNodes: 120, maxEdges: 160, maxDepth: 12, maxOutputLength: MAX_SVG, maxLayoutWork: 150_000 },
});
// The library is loaded: from here on each diagram has its own short time limit.
self.postMessage({ ready: true });

self.onmessage = async ({ data }) => {
	let svg = null;
	// No chart-supplied configuration, themes, or plugins. Ordinary comments
	// are fine; Mermaid frontmatter and %%{...} config directives stay as source.
	if (typeof data === "string" && data.length <= MAX_SOURCE && !data.includes("%%{") && !data.trimStart().startsWith("---")) {
		try {
			const result = await mermaid.render("console-diagram", data);
			if (typeof result.svg === "string" && result.svg.length <= MAX_SVG) svg = result.svg;
		} catch { /* Parse errors and unsupported syntax fall back to the original code. */ }
	}
	self.postMessage(svg);
};
