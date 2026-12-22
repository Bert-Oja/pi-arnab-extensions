import DOMPurify from "./vendor/purify.js";
import { enableInlineMermaidZoom, enableMermaidZoom, mermaidControlIcon, mermaidViewState, resetMermaidZoomObservers } from "./mermaid-zoom.js";

const MAX_SOURCE = 8_000;
const MAX_SVG = 256_000;
// Loading the library (2.6 MB, downloaded and started once per page) gets a generous allowance of its own;
// a diagram's limit starts only after that. A diagram that runs out of time is not remembered as failed, so it is
// tried again when the chat next redraws.
const LOAD_TIMEOUT_MS = 60_000;
const RENDER_TIMEOUT_MS = 10_000;
// Start drawing a little before a diagram scrolls into view.
const LOOKAHEAD = "600px 0px";
// Drawn diagrams kept for redraws, at about 15–25 KB each.
const CACHE_MAX = 48;
const cache = new Map();
const visible = new Set();
const stateKeys = new WeakMap();
const views = new Map();
let worker, ready, observer, active = false, resized, dialog;

/** Timings for debugging slow diagrams. Debug level: hidden unless the developer tools show verbose messages. */
const log = (...parts) => console.debug("[mermaid]", ...parts);
const since = (start) => `${Math.round(performance.now() - start)} ms`;

function stopWorker(current) {
	current.onmessage = current.onerror = current.onmessageerror = null;
	current.terminate();
	if (worker === current) worker = ready = undefined;
}

/** Start the worker and load the library, once. Resolves false if it cannot start. */
function startWorker() {
	if (ready) return ready;
	const start = performance.now();
	try { worker = new Worker(new URL("./mermaid-worker.js", import.meta.url)); }
	catch { return Promise.resolve(false); }
	const current = worker;
	ready = new Promise((resolve) => {
		const timeout = setTimeout(() => { log(`library did not load within ${LOAD_TIMEOUT_MS / 1000} s`); stopWorker(current); resolve(false); }, LOAD_TIMEOUT_MS);
		current.onmessage = ({ data }) => {
			if (!data?.ready) return;
			clearTimeout(timeout);
			current.onmessage = null;
			log(`library ready in ${since(start)}`);
			resolve(true);
		};
		current.onmessageerror = current.onerror = () => { clearTimeout(timeout); log("library failed to load"); stopWorker(current); resolve(false); };
	});
	return ready;
}

/** One diagram: its SVG or null, and whether to try again later (the worker failed rather than the diagram). */
async function fromWorker(source) {
	if (!await startWorker() || !worker) return { svg: null, retry: true };
	const current = worker;
	return new Promise((resolve) => {
		const finish = (result, stop = false) => {
			clearTimeout(timeout);
			current.onmessage = current.onerror = current.onmessageerror = null;
			if (stop) stopWorker(current);
			resolve(result);
		};
		const timeout = setTimeout(() => finish({ svg: null, retry: true }, true), RENDER_TIMEOUT_MS);
		current.onmessage = ({ data }) => finish({ svg: typeof data === "string" ? data : null, retry: false });
		current.onmessageerror = current.onerror = () => finish({ svg: null, retry: true }, true);
		try { current.postMessage(source); } catch { finish({ svg: null, retry: true }, true); }
	});
}

function image(svg) {
	if (typeof svg !== "string" || svg.length > MAX_SVG) return null;
	// A separate purifier instance: Markdown's hooks are for HTML/KaTeX, not SVG.
	// SVG styles are retained for the drawing, never inserted into the page DOM.
	const fragment = DOMPurify(window).sanitize(svg, {
		USE_PROFILES: { svg: true, svgFilters: true },
		FORBID_TAGS: ["a", "image", "foreignObject", "script", "animate", "animateTransform", "set"],
		FORBID_ATTR: ["href", "xlink:href"],
		RETURN_DOM_FRAGMENT: true,
	});
	if (fragment.children.length !== 1) return null;
	const element = fragment.firstElementChild;
	if (!(element instanceof SVGSVGElement)) return null;
	const { width, height } = element.viewBox.baseVal;
	if (!(width > 0 && height > 0 && Number.isFinite(width) && Number.isFinite(height))) return null;
	const scale = Math.min(1, 2400 / width, 2400 / height);
	const w = Math.max(1, Math.round(width * scale)), h = Math.max(1, Math.round(height * scale));
	element.setAttribute("width", w);
	element.setAttribute("height", h);
	const serialized = new XMLSerializer().serializeToString(element);
	// Use image mode (no scripts, interaction, or external resources), not an
	// inline SVG, object, or frame. A user can always inspect the retained source.
	return { src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(serialized)}`, w, h };
}

function diagramViewport(diagram, alt) {
	const scroll = document.createElement("div");
	scroll.className = "mermaid-scroll";
	scroll.tabIndex = 0;
	scroll.setAttribute("role", "region");
	scroll.setAttribute("aria-label", "Mermaid diagram");
	const img = new Image(diagram.w, diagram.h);
	img.alt = alt;
	img.decoding = "async";
	img.draggable = false;
	scroll.append(img);
	return { scroll, img };
}

function zoomToolbar() {
	const toolbar = document.createElement("div");
	toolbar.className = "mermaid-controls";
	toolbar.setAttribute("role", "group");
	toolbar.setAttribute("aria-label", "Diagram controls");
	return toolbar;
}

function openDiagram(diagram, trigger, key) {
	if (dialog) return;
	const feed = trigger.closest(".feed");
	const triggerOffset = trigger.getBoundingClientRect().top - feed.getBoundingClientRect().top;
	const panel = document.createElement("dialog");
	if (typeof panel.showModal !== "function") return;
	dialog = panel;
	panel.className = "mermaid-dialog";
	panel.setAttribute("aria-label", "Maximized Mermaid diagram");
	const header = document.createElement("div");
	header.className = "mermaid-dialog-header";
	const title = document.createElement("h2");
	title.textContent = "Mermaid diagram";
	const toolbar = zoomToolbar();
	const close = document.createElement("button");
	close.type = "button";
	close.append(mermaidControlIcon("m10 4-4 4 4 4"), "Back to chat");
	close.autofocus = true;
	close.onclick = () => panel.close();
	header.append(title, close);
	const footer = document.createElement("div");
	footer.className = "mermaid-dialog-footer";
	footer.append(toolbar);
	const { scroll, img } = diagramViewport(diagram, "Mermaid diagram");
	img.onerror = () => panel.close();
	panel.append(header, scroll, footer);
	// Keep chat shortcuts and reading-mode gestures out of the dialog. Native
	// dialog behavior still handles Escape, modal focus, and inert background.
	panel.addEventListener("keydown", (event) => event.stopPropagation());
	panel.addEventListener("close", () => {
		resize?.disconnect();
		window.removeEventListener("resize", layout);
		panel.remove();
		dialog = undefined;
		// Incoming replies can rebuild the feed while the dialog is open.
		const replacement = !trigger.isConnected && key
			? [...feed.querySelectorAll(".mermaid-diagram")].find((figure) => stateKeys.get(figure) === key)?.querySelector(".mermaid-open")
			: null;
		const target = trigger.isConnected ? trigger : replacement;
		if (!target) return;
		feed.dispatchEvent(new Event("programmatic-scroll"));
		const restore = () => {
			if (!target.isConnected || !target.getClientRects().length) return;
			feed.scrollTop += target.getBoundingClientRect().top - feed.getBoundingClientRect().top - triggerOffset;
		};
		restore();
		target.focus({ preventScroll: true });
		// Let the inline charts refit after the feed scrollbar is restored.
		requestAnimationFrame(() => {
			if (!dialog && document.activeElement === target) restore();
		});
	}, { once: true });
	document.body.append(panel);
	panel.showModal();
	const { layout } = enableMermaidZoom(scroll, img, diagram, toolbar, {
		maximized: true,
		measure: () => ({ width: scroll.offsetWidth, height: scroll.offsetHeight }),
	});
	const resize = typeof ResizeObserver === "function" ? new ResizeObserver(layout) : null;
	resize?.observe(scroll);
	window.addEventListener("resize", layout);
	img.src = diagram.src;
}

function display(pre, diagram) {
	if (!diagram) {
		pre.title = "Diagram unavailable; showing Mermaid source";
		return;
	}
	const figure = document.createElement("div");
	figure.className = "mermaid-diagram";
	const { scroll, img } = diagramViewport(diagram, "Mermaid diagram. Source is available in the diagram controls.");
	img.onerror = () => {
		if (!figure.isConnected) return;
		figure.replaceWith(pre);
		resized?.();
	};
	img.src = diagram.src;
	const details = document.createElement("details");
	const summary = document.createElement("summary");
	summary.textContent = "Show source";
	details.append(summary);
	const toolbar = zoomToolbar();
	const controls = document.createElement("div");
	controls.className = "mermaid-options";
	controls.append(toolbar, details);
	const header = document.createElement("div");
	header.className = "mermaid-inline-header";
	const title = document.createElement("span");
	title.textContent = "Mermaid diagram";
	const open = document.createElement("button");
	open.type = "button";
	open.className = "mermaid-open";
	open.textContent = "View larger";
	open.setAttribute("aria-haspopup", "dialog");
	header.append(title, open);
	// Keep View larger reachable above a folded chart.
	figure.append(header, scroll, controls);
	const key = stateKeys.get(pre);
	stateKeys.set(figure, key);
	const saved = views.get(key);
	details.open = saved?.sourceOpen ?? false;
	pre.replaceWith(figure);
	details.append(pre);
	pre.removeAttribute("data-mermaid-source");
	open.onclick = () => openDiagram(diagram, open, key);
	enableInlineMermaidZoom(scroll, img, diagram, header, toolbar, summary, saved);
}

async function next() {
	if (active) return;
	for (const pre of visible) {
		visible.delete(pre);
		if (!pre.isConnected) continue;
		observer.unobserve(pre);
		const source = pre.textContent;
		let result = cache.get(source);
		if (!cache.has(source)) {
			active = true;
			const start = performance.now();
			let outcome = { svg: null, retry: false };
			result = null;
			try {
				outcome = await fromWorker(source);
				result = outcome.svg ? image(outcome.svg) : null;
			} catch { /* Retain the original source. */ }
			if (!outcome.retry) {
				cache.set(source, result);
				if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
			}
			log(`diagram ${result ? "drawn" : outcome.retry ? "not drawn in time, will retry" : "kept as source"} in ${since(start)}`);
			active = false;
		}
		if (pre.isConnected) {
			display(pre, result);
			resized?.();
		}
	}
}

/** Chat rebuilds its DOM for new messages and marks; preserve each diagram's view. */
export function rememberMermaidViews(feed) {
	for (const figure of feed.querySelectorAll(".mermaid-diagram")) {
		const key = stateKeys.get(figure);
		if (!key) continue;
		const state = mermaidViewState(figure.querySelector(".mermaid-scroll"));
		if (!state) continue;
		const sourceOpen = figure.querySelector("details").open;
		views.delete(key);
		if (state.zoom !== 1 || sourceOpen) views.set(key, { ...state, sourceOpen });
		if (views.size > 48) views.delete(views.keys().next().value);
	}
}

/** Re-observe after replacing the chat DOM. Offscreen and clipped blocks need no work. */
export function renderMermaid(feed, onResize) {
	observer?.disconnect();
	resetMermaidZoomObservers(feed);
	visible.clear();
	resized = onResize;
	if (typeof IntersectionObserver !== "function" || typeof Worker !== "function") return;
	const ordinals = new Map();
	const pending = feed.querySelectorAll("pre[data-mermaid-source]");
	// Load the library as soon as a diagram is in the chat, not when the first one scrolls into view.
	if (pending.length) void startWorker();
	for (const pre of pending) {
		const message = pre.closest("[data-mid]")?.dataset.mid;
		if (message) {
			const n = ordinals.get(message) ?? 0;
			ordinals.set(message, n + 1);
			stateKeys.set(pre, `${message}:${n}`);
		}
		const source = pre.textContent;
		if (!source || source.length > MAX_SOURCE) {
			display(pre, null);
			continue;
		}
		if (cache.has(source)) { display(pre, cache.get(source)); continue; }
		observer ??= new IntersectionObserver((entries) => {
			for (const entry of entries) {
				if (entry.isIntersecting) visible.add(entry.target);
				else visible.delete(entry.target);
			}
			void next();
		}, { root: feed, rootMargin: LOOKAHEAD });
		observer.observe(pre);
	}
}
