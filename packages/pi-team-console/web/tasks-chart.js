// The Tasks chart: open tasks per day, stacked by status. Drawn as plain SVG so the page needs no charting library.
// The drawing is a function of its data and width, so it can be redrawn at any size. Text is set with textContent.
const NS = "http://www.w3.org/2000/svg";

/** Bottom to top. The colours match the status marks in the task list. */
export const LAYERS = [
	{ key: "in_progress", label: "In progress", colour: "#fbbf24" },
	{ key: "pending", label: "Pending", colour: "#6ea8fe" },
	{ key: "blocked", label: "Blocked", colour: "#fb923c" },
	{ key: "unknown", label: "Status not recorded", colour: "url(#tc-hatch)" },
];

const svgEl = (name, attrs = {}, text) => {
	const node = document.createElementNS(NS, name);
	for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
	if (text !== undefined) node.textContent = String(text);
	return node;
};

const dayFormat = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const dayLabel = (day) => dayFormat.format(new Date(`${day}T12:00:00`));
const shortLabel = (day) => dayLabel(day);

export const totalOf = (point) => point.in_progress + point.pending + point.blocked + point.unknown;

/** A round top for the axis: 10, 20, 50 … so the gridlines read as whole numbers. */
export function niceMax(value) {
	if (value <= 5) return 5;
	if (value <= 10) return 10;
	const step = 10 ** Math.floor(Math.log10(value));
	for (const factor of [1, 2, 2.5, 5, 10]) if (value <= factor * step) return factor * step;
	return 10 * step;
}

/** Which day column a horizontal position belongs to, clamped to the plot. */
export function dayIndexAt(x, left, width, count) {
	if (count <= 1) return 0;
	return Math.max(0, Math.min(count - 1, Math.round(((x - left) / width) * (count - 1))));
}

/** Draws the chart into `host` and returns what the page needs to move the readout. */
export function drawChart(host, series, { selected, onSelect }) {
	const days = series.days;
	const width = Math.max(240, Math.floor(host.clientWidth));
	const small = width < 500;
	const height = small ? 230 : 300;
	const left = small ? 30 : 36, right = 8, top = 12, bottom = 24;
	const plot = width - left - right;
	const max = niceMax(Math.max(1, ...days.map(totalOf)));
	const x = (i) => left + (days.length > 1 ? (plot * i) / (days.length - 1) : plot / 2);
	const y = (value) => top + (height - top - bottom) * (1 - value / max);
	const svg = svgEl("svg", { viewBox: `0 0 ${width} ${height}`, width, height, role: "img", "aria-label": "Open tasks by status over time" });
	const defs = svgEl("defs");
	const pattern = svgEl("pattern", { id: "tc-hatch", width: 6, height: 6, patternUnits: "userSpaceOnUse", patternTransform: "rotate(45)" });
	pattern.append(svgEl("rect", { width: 6, height: 6, fill: "#2a3140" }), svgEl("rect", { width: 2.2, height: 6, fill: "#4a5468" }));
	defs.append(pattern);
	svg.append(defs);
	for (const value of [0, max / 2, max]) {
		svg.append(svgEl("line", { x1: left, x2: width - right, y1: y(value), y2: y(value), class: "tc-grid" }), svgEl("text", { x: left - 6, y: y(value) + 4, "text-anchor": "end", class: "tc-tick" }, Number.isInteger(value) ? value : value.toFixed(1)));
	}
	const ticks = small ? 4 : 7;
	const step = Math.max(1, Math.ceil(days.length / ticks));
	days.forEach((point, i) => {
		const lastTick = i === days.length - 1;
		if (!lastTick && (i % step !== 0 || days.length - 1 - i < step * 0.7)) return;
		svg.append(svgEl("text", { x: x(i), y: height - 6, "text-anchor": lastTick && days.length > 1 ? "end" : i === 0 ? "start" : "middle", class: "tc-tick" }, shortLabel(point.d)));
	});
	const base = days.map(() => 0);
	for (const layer of LAYERS) {
		const upper = days.map((point, i) => base[i] + point[layer.key]);
		if (upper.some((value, i) => value !== base[i])) {
			const forward = upper.map((value, i) => `${x(i)},${y(value)}`).join("L");
			const back = days.map((_, i) => days.length - 1 - i).map((i) => `${x(i)},${y(base[i])}`).join("L");
			svg.append(svgEl("path", { d: days.length > 1 ? `M${forward}L${back}Z` : `M${x(0) - 4},${y(upper[0])}h8V${y(base[0])}h-8Z`, fill: layer.colour, "fill-opacity": layer.key === "unknown" ? 1 : 0.85, class: "tc-area" }));
		}
		upper.forEach((value, i) => { base[i] = value; });
	}
	if (series.recordedFrom) {
		const boundary = days.findIndex((point) => point.d === series.recordedFrom);
		if (boundary > 0) svg.append(svgEl("line", { x1: x(boundary), x2: x(boundary), y1: top, y2: height - bottom, class: "tc-boundary" }));
	}
	const cursor = svgEl("line", { y1: top, y2: height - bottom, class: "tc-cursor" });
	const dot = svgEl("circle", { r: 3.5, class: "tc-dot" });
	svg.append(cursor, dot);
	let current = 0;
	const place = (index) => {
		current = index;
		cursor.setAttribute("x1", x(index));
		cursor.setAttribute("x2", x(index));
		dot.setAttribute("cx", x(index));
		dot.setAttribute("cy", y(totalOf(days[index])));
	};
	const catcher = svgEl("rect", { x: left, y: top, width: plot, height: height - top - bottom, fill: "transparent" });
	const pick = (event) => {
		const box = svg.getBoundingClientRect();
		const index = dayIndexAt(((event.clientX - box.left) / box.width) * width, left, plot, days.length);
		place(index);
		onSelect(index);
	};
	catcher.addEventListener("pointerdown", pick);
	catcher.addEventListener("pointermove", (event) => { if (event.pointerType === "mouse" || event.buttons) pick(event); });
	svg.append(catcher);
	// Arrow keys read one day at a time, for anyone without a pointer.
	svg.setAttribute("tabindex", "0");
	svg.addEventListener("keydown", (event) => {
		const next = { ArrowLeft: current - 1, ArrowRight: current + 1, Home: 0, End: days.length - 1 }[event.key];
		if (next === undefined) return;
		event.preventDefault();
		const index = Math.max(0, Math.min(days.length - 1, next));
		place(index);
		onSelect(index);
	});
	host.replaceChildren(svg);
	const index = Math.max(0, Math.min(days.length - 1, selected));
	place(index);
	return { place, count: days.length };
}

/** The numbers behind the picture, for screen readers and anyone who prefers a table. */
export function dataTable(series) {
	const table = document.createElement("table");
	table.className = "tc-table";
	const caption = document.createElement("caption");
	caption.textContent = "Open tasks by status, at the end of each day";
	const head = table.createTHead().insertRow();
	for (const label of ["Day", ...LAYERS.map((layer) => layer.label), "Open"]) {
		const cell = document.createElement("th");
		cell.scope = "col";
		cell.textContent = label;
		head.append(cell);
	}
	const body = table.createTBody();
	for (const point of [...series.days].reverse()) {
		const row = body.insertRow();
		const day = document.createElement("th");
		day.scope = "row";
		day.textContent = dayLabel(point.d);
		row.append(day);
		for (const value of [...LAYERS.map((layer) => point[layer.key]), totalOf(point)]) row.insertCell().textContent = String(value);
	}
	table.prepend(caption);
	return table;
}
