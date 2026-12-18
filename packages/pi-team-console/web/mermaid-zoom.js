const MAX_ZOOM = 5;
const STEP = 1.5;
const views = new WeakMap();
const viewports = new Set();
const optionLayouts = new WeakMap();
const GUTTER = 6;
let feed, observer;
let listening = false;

export const fitScale = (image, width, height, upscale = false) => Math.min(upscale ? Infinity : 1, width / image.w, height / image.h);
export const clampZoom = (zoom) => Math.max(1, Math.min(MAX_ZOOM, zoom));
export const zoomLabel = (zoom) => `${Math.round(zoom * 100) / 100}×`;

export function mermaidControlIcon(path) {
	const ns = "http://www.w3.org/2000/svg";
	const icon = document.createElementNS(ns, "svg");
	icon.setAttribute("viewBox", "0 0 16 16");
	icon.setAttribute("aria-hidden", "true");
	icon.setAttribute("focusable", "false");
	const stroke = document.createElementNS(ns, "path");
	stroke.setAttribute("d", path);
	icon.append(stroke);
	return icon;
}

export function compactHeight(viewportHeight, availableHeight) {
	return Math.min(0.55 * viewportHeight, 480, availableHeight);
}

export function zoomAnchor(scroll, point, zoom) {
	return { x: (scroll.x + point.x) / zoom, y: (scroll.y + point.y) / zoom };
}

export function zoomOffset(anchor, point, zoom) {
	return { x: anchor.x * zoom - point.x, y: anchor.y * zoom - point.y };
}

function layoutAll() {
	for (const viewport of viewports) {
		if (viewport.isConnected) views.get(viewport)?.layout();
	}
}

export function resetMermaidZoomObservers(pane) {
	observer?.disconnect();
	viewports.clear();
	feed = pane;
	observer?.observe(feed);
}

export function mermaidViewState(scroll) {
	return views.get(scroll)?.snapshot();
}

export function enableMermaidZoom(scroll, img, image, toolbar, { measure, maximized = false, saved }) {
	let zoom = saved?.zoom ?? 1;
	let fit = 0;
	let drag, touch;
	const button = (label, title, path) => {
		const el = document.createElement("button");
		el.type = "button";
		if (path) el.append(mermaidControlIcon(path));
		else el.textContent = label;
		el.title = title;
		el.setAttribute("aria-label", title);
		toolbar.append(el);
		return el;
	};
	const out = button("−", "Zoom out", "M4 8h8");
	const readout = maximized ? document.createElement("span") : null;
	if (readout) {
		readout.className = "mermaid-zoom-readout";
		readout.title = "Zoom relative to Fit";
		toolbar.append(readout);
	}
	const plus = button("+", "Zoom in", "M4 8h8M8 4v8");
	const reset = button("Fit", "Fit diagram");
	const position = () => ({ x: scroll.scrollLeft, y: scroll.scrollTop });
	const center = () => ({ x: scroll.clientWidth / 2, y: scroll.clientHeight / 2 });
	const move = ({ x, y }) => { scroll.scrollLeft = x; scroll.scrollTop = y; };
	const snapshot = () => ({ zoom, ...position() });
	const origin = () => {
		if (!maximized) return { x: 0, y: 0 };
		const box = scroll.getBoundingClientRect(), content = img.getBoundingClientRect();
		return { x: content.left - box.left + scroll.scrollLeft, y: content.top - box.top + scroll.scrollTop };
	};
	const anchorAt = (point, scale) => {
		const { x, y } = origin();
		return zoomAnchor({ x: scroll.scrollLeft - x, y: scroll.scrollTop - y }, point, scale);
	};
	const moveTo = (anchor, point, scale) => {
		const offset = zoomOffset(anchor, point, scale), { x, y } = origin();
		move({ x: offset.x + x, y: offset.y + y });
	};

	function paint() {
		img.style.width = `${Math.max(1, Math.floor(image.w * fit * zoom))}px`;
		img.style.height = `${Math.max(1, Math.floor(image.h * fit * zoom))}px`;
		scroll.dataset.zoomed = String(zoom > 1);
		if (readout) {
			const label = zoomLabel(zoom);
			if (readout.textContent !== label) readout.textContent = label;
		}
		// Keep focus on a control after it reaches a limit. Aria-disabled plus the
		// clamped handlers prevents extra zoom without losing keyboard focus.
		out.setAttribute("aria-disabled", String(zoom === 1));
		plus.setAttribute("aria-disabled", String(zoom === MAX_ZOOM));
		reset.setAttribute("aria-disabled", String(zoom === 1));
	}

	function layout() {
		const { width, height } = measure();
		if (!(width > 0 && height > 0)) return;
		const next = fitScale(image, width, height, maximized);
		if (next === fit) return;
		const old = fit;
		const anchor = old && anchorAt(center(), old * zoom);
		fit = next;
		// Inline zoom changes only the contents. The modal has a CSS-sized viewport.
		if (!maximized) scroll.style.height = `${Math.max(1, Math.floor(image.h * fit))}px`;
		paint();
		if (anchor && zoom > 1) moveTo(anchor, center(), fit * zoom);
		else if (!old && saved) move(saved);
	}

	function setZoom(value, point = center(), anchor = anchorAt(point, zoom)) {
		zoom = clampZoom(value);
		paint();
		if (zoom === 1) move({ x: 0, y: 0 });
		else moveTo(anchor, point, zoom);
	}

	out.onclick = () => setZoom(zoom / STEP);
	plus.onclick = () => setZoom(zoom * STEP);
	reset.onclick = () => setZoom(1);

	const point = ({ clientX, clientY }) => {
		const box = scroll.getBoundingClientRect();
		return { x: clientX - box.left, y: clientY - box.top };
	};
	const midpoint = (a, b) => point({ clientX: (a.clientX + b.clientX) / 2, clientY: (a.clientY + b.clientY) / 2 });
	const distance = (a, b) => Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY));
	const dragFrom = (contact) => ({ origin: point(contact), scroll: position() });
	function pan(contact, start) {
		const p = point(contact);
		move({ x: start.scroll.x + start.origin.x - p.x, y: start.scroll.y + start.origin.y - p.y });
	}

	// Only contacts that start inside this diagram participate. Leave vertical
	// scrolling to the browser for a one-finger swipe at Fit.
	const contacts = (event) => Array.from(event.touches).filter((contact) => scroll.contains(contact.target));
	function touchStart(event) {
		const [a, b] = contacts(event);
		if (b) {
			event.preventDefault();
			touch = { distance: distance(a, b), zoom, anchor: anchorAt(midpoint(a, b), zoom) };
		} else if (a && zoom > 1) {
			event.preventDefault();
			touch = dragFrom(a);
		}
	}
	scroll.addEventListener("touchstart", touchStart, { passive: false });
	scroll.addEventListener("touchmove", (event) => {
		if (!touch) return;
		const [a, b] = contacts(event);
		if (b && touch.anchor) {
			event.preventDefault();
			setZoom(touch.zoom * distance(a, b) / touch.distance, midpoint(a, b), touch.anchor);
		} else if (a && touch.origin) {
			event.preventDefault();
			pan(a, touch);
		}
	}, { passive: false });
	scroll.addEventListener("touchend", (event) => {
		const [a, b] = contacts(event);
		if (!touch || b) return;
		touch = a && zoom > 1 ? dragFrom(a) : undefined;
	});
	scroll.addEventListener("touchcancel", () => { touch = undefined; });

	scroll.addEventListener("pointerdown", (event) => {
		if (event.pointerType === "touch" || event.button !== 0 || zoom === 1) return;
		// Let scrollbars retain their native behavior.
		if (event.target !== img) return;
		drag = { id: event.pointerId, ...dragFrom(event) };
		scroll.setPointerCapture(event.pointerId);
		scroll.classList.add("dragging");
	});
	scroll.addEventListener("pointermove", (event) => {
		if (drag?.id === event.pointerId) pan(event, drag);
	});
	scroll.addEventListener("lostpointercapture", (event) => {
		if (drag?.id !== event.pointerId) return;
		drag = undefined;
		scroll.classList.remove("dragging");
	});

	layout();
	return { snapshot, layout };
}

export function enableInlineMermaidZoom(scroll, img, image, header, toolbar, summary, saved) {
	const options = toolbar.parentElement;
	const controlsBottom = () => Math.max(toolbar.getBoundingClientRect().bottom, summary.getBoundingClientRect().bottom);
	const state = enableMermaidZoom(scroll, img, image, toolbar, {
		saved,
		measure: () => {
			const box = scroll.getBoundingClientRect();
			// Leave room for the header and footer controls, but not the optional source below.
			const overhead = Math.ceil(box.top - header.getBoundingClientRect().top + controlsBottom() - box.bottom);
			return { width: box.width, height: compactHeight(window.innerHeight, Math.max(1, feed.clientHeight - overhead - 2 * GUTTER)) };
		},
	});
	views.set(scroll, state);
	viewports.add(scroll);
	if (!listening) {
		listening = true;
		// A viewport can get taller without resizing any currently fitted diagram.
		window.addEventListener("resize", layoutAll);
	}
	if (typeof ResizeObserver === "function") {
		if (!observer) {
			observer = new ResizeObserver((entries) => {
				// Composer, keyboard, or status-panel changes can resize the chat
				// without resizing the window or any previously fitted diagram.
				if (entries.some(({ target }) => target === feed)) return layoutAll();
				const layouts = new Set(entries.map(({ target }) => views.get(target)?.layout ?? optionLayouts.get(target)));
				for (const update of layouts) update?.();
			});
			observer.observe(feed);
		}
		optionLayouts.set(header, state.layout);
		optionLayouts.set(options, state.layout);
		observer.observe(header);
		observer.observe(scroll);
		observer.observe(options);
	}
}
