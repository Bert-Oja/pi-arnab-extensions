/**
 * Open tasks by status over time, rebuilt from the Worklist's own records. Pure: the caller hands over rows it already
 * filtered for the viewer, so this file never decides who may see what and never touches the database.
 *
 * What the records can and cannot say:
 * - A task is open from its creation until it is closed, minus any period between a close and a later reopening.
 * - Tasks imported from the old tracker carry no history before the import. They have a close time only as the old
 *   tracker's last update, and no record of when work started, so before the import their open time has no status split.
 * - "Blocked" is derived from the task's prerequisites as linked today. A link added or removed later is not replayed.
 */

export type Layer = "in_progress" | "pending" | "blocked" | "unknown";
export interface DayPoint { d: string; in_progress: number; pending: number; blocked: number; unknown: number }

export interface StatsTask {
	id: number;
	/** Whether the viewer may see this task. Hidden tasks still decide whether a visible one is blocked. */
	visible: boolean;
	createdAt: string;
	startedAt?: string;
	/** The final state: only completed counts as finishing a prerequisite. */
	status: "pending" | "in_progress" | "completed" | "cancelled";
	closedAt?: string;
	prerequisites: number[];
	/** When the task was imported, with the status and last update it carried then. */
	imported?: { at: string; status: string; updatedAt?: string };
}
export interface StatsEvent { task: number; at: string; kind: string }

export interface SeriesInput {
	tasks: StatsTask[];
	events: StatsEvent[];
	/** Calendar days to return, oldest first, as `YYYY-MM-DD` in the viewer's zone. */
	days: string[];
	timeZone: string;
	now: number;
}
export interface SeriesResult {
	days: DayPoint[];
	/** The first day with a recorded status split, when earlier days have none. */
	recordedFrom?: string;
	/** The day of the first visible task, in the viewer's zone. */
	firstTask?: string;
}

interface Closure { from: number; to: number; kind: "completed" | "cancelled" }
interface Timeline {
	task: StatsTask;
	created: number;
	started: number;
	closures: Closure[];
	changes: { at: number; status: "in_progress" | "pending" }[];
	importedAt?: number;
	importedStatus?: "in_progress" | "pending";
}

const ms = (iso: string | undefined): number => {
	const n = iso ? Date.parse(iso) : NaN;
	return Number.isFinite(n) ? n : NaN;
};

export function timeZoneOk(zone: string): boolean {
	try {
		new Intl.DateTimeFormat("en-US", { timeZone: zone });
		return zone.length <= 64;
	} catch {
		return false;
	}
}

function zoneOffset(at: number, zone: string): number {
	const parts = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }).formatToParts(new Date(at));
	const get = (type: string) => Number(parts.find((part) => part.type === type)?.value);
	return Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second")) - Math.floor(at / 1000) * 1000;
}

/** The calendar day an instant falls on in a zone. */
export function dayOf(at: number, zone: string): string {
	const offset = zoneOffset(at, zone);
	return new Date(at + offset).toISOString().slice(0, 10);
}

/** The first instant of a calendar day in a zone. */
export function startOfDay(day: string, zone: string): number {
	const [y, m, d] = day.split("-").map(Number);
	const guess = Date.UTC(y!, m! - 1, d!);
	return guess - zoneOffset(guess - zoneOffset(guess, zone), zone);
}

/** The `count` calendar days ending on `last`, oldest first. */
export function lastDays(last: string, count: number): string[] {
	const out: string[] = [];
	const end = Date.parse(`${last}T00:00:00Z`);
	for (let i = count - 1; i >= 0; i--) out.push(new Date(end - i * 86_400_000).toISOString().slice(0, 10));
	return out;
}

function timeline(task: StatsTask, events: StatsEvent[]): Timeline {
	const line: Timeline = { task, created: ms(task.createdAt), started: ms(task.startedAt), closures: [], changes: [] };
	if (task.imported) {
		line.importedAt = ms(task.imported.at);
		line.importedStatus = task.imported.status === "in_progress" ? "in_progress" : "pending";
		const was = task.imported.status;
		const updated = ms(task.imported.updatedAt);
		if ((was === "completed" || was === "cancelled") && Number.isFinite(updated)) line.closures.push({ from: updated, to: Infinity, kind: was });
	}
	let hadClose = line.closures.length > 0;
	for (const event of events) {
		const at = ms(event.at);
		if (!Number.isFinite(at)) continue;
		if (event.kind === "completed" || event.kind === "cancelled") {
			const open = line.closures.at(-1);
			if (open && open.to === Infinity) open.to = at; // closed again without a recorded reopening: keep the later close only
			line.closures.push({ from: at, to: Infinity, kind: event.kind });
			hadClose = true;
		} else if (event.kind === "reopened") {
			const open = line.closures.at(-1);
			if (open && open.to === Infinity) open.to = at;
			line.changes.push({ at, status: "pending" });
		} else if (event.kind === "in_progress" || event.kind === "pending") line.changes.push({ at, status: event.kind });
	}
	if (!hadClose && !task.imported && task.closedAt && (task.status === "completed" || task.status === "cancelled")) {
		const at = ms(task.closedAt);
		if (Number.isFinite(at)) line.closures.push({ from: at, to: Infinity, kind: task.status });
	}
	return line;
}

const closedAt = (line: Timeline, e: number, kind?: Closure["kind"]): boolean => line.closures.some((c) => c.from <= e && e < c.to && (!kind || c.kind === kind));
const isOpen = (line: Timeline, e: number): boolean => line.created <= e && !closedAt(line, e);

function statusAt(line: Timeline, e: number): Layer {
	if (line.importedAt !== undefined && e < line.importedAt) return "unknown";
	let status: "in_progress" | "pending" = line.importedStatus ?? (line.started <= e ? "in_progress" : "pending");
	let at = -Infinity;
	for (const change of line.changes) if (change.at <= e && change.at >= at) { status = change.status; at = change.at; }
	return status;
}

export function buildSeries(input: SeriesInput): SeriesResult {
	const grouped = new Map<number, StatsEvent[]>();
	for (const event of input.events) {
		const list = grouped.get(event.task);
		if (list) list.push(event);
		else grouped.set(event.task, [event]);
	}
	for (const list of grouped.values()) list.sort((a, b) => ms(a.at) - ms(b.at));
	const lines = new Map<number, Timeline>();
	for (const task of input.tasks) lines.set(task.id, timeline(task, grouped.get(task.id) ?? []));
	const mine = [...lines.values()].filter((line) => line.task.visible && Number.isFinite(line.created));
	const days: DayPoint[] = input.days.map((d) => {
		const e = Math.min(startOfDay(new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10), input.timeZone) - 1, input.now);
		const point: DayPoint = { d, in_progress: 0, pending: 0, blocked: 0, unknown: 0 };
		for (const line of mine) {
			if (!isOpen(line, e)) continue;
			const status = statusAt(line, e);
			if (status === "unknown") { point.unknown++; continue; }
			const waits = line.task.prerequisites.some((id) => {
				const prerequisite = lines.get(id);
				return prerequisite !== undefined && prerequisite.created <= e && !closedAt(prerequisite, e, "completed");
			});
			point[waits ? "blocked" : status]++;
		}
		return point;
	});
	const imports = mine.map((line) => line.importedAt).filter((at): at is number => at !== undefined && Number.isFinite(at));
	const recorded = imports.length ? dayOf(Math.min(...imports), input.timeZone) : undefined;
	const first = mine.length ? dayOf(Math.min(...mine.map((line) => line.created)), input.timeZone) : undefined;
	return {
		days,
		...(recorded && days.some((day) => day.unknown > 0) ? { recordedFrom: recorded } : {}),
		...(first ? { firstTask: first } : {}),
	};
}
