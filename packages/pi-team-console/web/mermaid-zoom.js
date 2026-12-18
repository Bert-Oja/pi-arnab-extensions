const MAX_ZOOM = 5;
const STEP = 1.5;
const views = new WeakMap();
const viewports = new Set();
const optionLayouts = new WeakMap();
const GUTTER = 6;
const REVEAL_SETTLE_MS = 400; // The mobile reading header can animate after a click or keypress.
let feed, observer;
let listening = false;

export const fitScale = (image, width, height) => Math.min(1, width / image.w, height / image.h);
export const clampZoom = (zoom) => Math.max(1, Math.min(MAX_ZOOM, zoom));

export function diagramFits(image, width, viewportHeight, availableHeight) {
	const compact = fitScale(image, width, Math.min(0.55 * viewportHeight, 480, availableHeight));
	const tall = fitScale(image, width, availableHeight);
	const canExpand = Math.floor(image.h * tall) > Math.floor(image.h * compact);
	return { compact, tall, canExpand };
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

/** Hold the viewport at Fit size; zooming changes its contents, not the chat layout. */
export function enableMermaidZoom(scroll, img, image, toolbar, summary, saved, onHeightChange) {
	let zoom = saved?.zoom ?? 1;
	let expanded = saved?.expanded ?? false;
	const options = toolbar.parentElement;
	const controlsBottom = () => Math.max(toolbar.getBoundingClientRect().bottom, summary.getBoundingClientRect().bottom);
	let fit = 0;
	let revealUntil = 0;
	let drag, touch;
	const button = (label, title) => {
		const el = document.createElement("button");
		el.type = "button";
		el.textContent = label;
		el.title = title;
		el.setAttribute("aria-label", title);
		toolbar.append(el);
		return el;
	};
	const out = button("−", "Zoom out");
	const plus = button("+", "Zoom in");
	const reset = button("Fit", "Fit diagram");
	const expand = button("Expand height", "Expand height");
	expand.hidden = true;
	const position = () => ({ x: scroll.scrollLeft, y: scroll.scrollTop });
	const center = () => ({ x: scroll.clientWidth / 2, y: scroll.clientHeight / 2 });
	const move = ({ x, y }) => { scroll.scrollLeft = x; scroll.scrollTop = y; };
	const snapshot = () => ({ zoom, expanded, ...position() });

	function paint() {
		img.style.width = `${Math.max(1, Math.floor(image.w * fit * zoom))}px`;
		img.style.height = `${Math.max(1, Math.floor(image.h * fit * zoom))}px`;
		scroll.dataset.zoomed = String(zoom > 1);
		// Keep focus on a control after it reaches a limit. Aria-disabled plus the
		// clamped handlers prevents extra zoom without losing keyboard focus.
		out.setAttribute("aria-disabled", String(zoom === 1));
		plus.setAttribute("aria-disabled", String(zoom === MAX_ZOOM));
		reset.setAttribute("aria-disabled", String(zoom === 1));
	}

	function revealChart() {
		if (!scroll.isConnected || performance.now() > revealUntil) return;
		// Bring the whole chart and its controls into the pane, rather than
		// aligning to just the button and risking a clipped top edge.
		const top = feed.getBoundingClientRect().top + feed.clientTop;
		const above = scroll.getBoundingClientRect().top - top - GUTTER;
		const below = controlsBottom() - (top + feed.clientHeight - GUTTER);
		const delta = above < 0 ? Math.floor(above) : below > 0 ? Math.ceil(below) : 0;
		if (delta) {
			feed.dispatchEvent(new Event("programmatic-scroll"));
			feed.scrollTop += delta;
		}
	}

	function layout() {
		const width = scroll.getBoundingClientRect().width;
		if (!(width > 0) || !feed.clientHeight) return;
		const label = expanded ? "Collapse height" : "Expand height";
		if (expand.textContent !== label) {
			expand.textContent = label;
			expand.title = label;
			expand.setAttribute("aria-label", label);
		}
		// Include the button when measuring, so wrapping at a narrow width can't
		// make the expand option repeatedly appear and disappear. Count the source
		// toggle, not the code underneath it when it is open.
		expand.hidden = false;
		const overhead = controlsBottom() - scroll.getBoundingClientRect().bottom;
		const available = Math.max(1, feed.clientHeight - Math.ceil(overhead) - 2 * GUTTER);
		const { compact, tall, canExpand } = diagramFits(image, width, window.innerHeight, available);
		// Keep Collapse available (and focused) if the pane momentarily shrinks so
		// much that the expanded and compact sizes are the same.
		expand.hidden = !canExpand && !expanded;
		expand.setAttribute("aria-expanded", String(expanded));
		const next = canExpand && expanded ? tall : compact;
		if (next !== fit) {
			const old = fit;
			const anchor = old && zoomAnchor(position(), center(), old * zoom);
			fit = next;
			scroll.style.height = `${Math.max(1, Math.floor(image.h * fit))}px`;
			paint();
			if (anchor && zoom > 1) move(zoomOffset(anchor, center(), fit * zoom));
			else if (!old && saved) move(saved);
		}
		revealChart();
	}

	function setZoom(value, point = center(), anchor = zoomAnchor(position(), point, zoom)) {
		zoom = clampZoom(value);
		paint();
		move(zoom === 1 ? { x: 0, y: 0 } : zoomOffset(anchor, point, zoom));
	}

	out.onclick = () => setZoom(zoom / STEP);
	plus.onclick = () => setZoom(zoom * STEP);
	reset.onclick = () => setZoom(1);
	expand.onclick = () => {
		if (expand.hidden) return;
		feed.dispatchEvent(new Event("programmatic-scroll"));
		expanded = !expanded;
		layout();
		onHeightChange(expanded);
		revealUntil = performance.now() + REVEAL_SETTLE_MS;
		revealChart();
		// Recheck after focus-induced scroll and scroll anchoring have settled.
		requestAnimationFrame(() => requestAnimationFrame(revealChart));
	};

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
			touch = { distance: distance(a, b), zoom, anchor: zoomAnchor(position(), midpoint(a, b), zoom) };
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

	views.set(scroll, { snapshot, layout });
	viewports.add(scroll);
	if (!listening) {
		listening = true;
		// A viewport can get taller without resizing any currently fitted diagram.
		window.addEventListener("resize", layoutAll);
	}
	layout();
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
		optionLayouts.set(options, layout);
		observer.observe(scroll);
		observer.observe(options);
	}
}
