import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { type Static, Type } from "typebox";

import type { Change, CreateOptions, ListOptions, TaskDetail, TaskSummary, UpdateOptions, Worklist } from "./api.ts";

const uuidPattern = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$/;
const idPattern = /^(?:T#)?[0-9]+$/;
const uuid = Type.String({ pattern: uuidPattern.source });
const assignment = Type.Union([Type.Literal("self"), uuid]);
const agentFilter = Type.Union([Type.Literal("self"), Type.Literal("all"), Type.Array(uuid, { minItems: 1 })]);
const taskId = Type.Union([
	Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
	Type.String({ pattern: idPattern.source }),
], { description: "Task ID, e.g. 123 or T#123" });
const statuses = ["pending", "in_progress", "completed", "cancelled"] as const;
const subject = Type.String({ minLength: 1 });

const createParams = Type.Object({
	subject,
	description: Type.Optional(Type.String()),
	assignee: Type.Optional(assignment),
	blockedBy: Type.Optional(Type.Array(taskId)),
}, { additionalProperties: false });

const listParams = Type.Object({
	assignee: Type.Optional(agentFilter),
	createdBy: Type.Optional(agentFilter),
	status: Type.Optional(Type.Enum(["open", ...statuses, "blocked", "all"], { type: "string" })),
	query: Type.Optional(Type.String({ description: "Case-insensitive regex over subject and description" })),
	limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100, description: "Page size (default 30)" })),
	cursor: Type.Optional(Type.String({ description: "Cursor from the previous page" })),
}, { additionalProperties: false });

const getParams = Type.Object({
	taskId,
	history: Type.Optional(Type.Boolean()),
}, { additionalProperties: false });

const updateParams = Type.Object({
	taskId,
	subject: Type.Optional(subject),
	description: Type.Optional(Type.String()),
	assignee: Type.Optional(assignment),
	status: Type.Optional(Type.Enum(statuses, { type: "string" })),
	result: Type.Optional(Type.String()),
	addBlockedBy: Type.Optional(Type.Array(taskId)),
	removeBlockedBy: Type.Optional(Type.Array(taskId)),
}, { additionalProperties: false });

function parseId(value: unknown, field = "taskId"): number {
	const id = typeof value === "string" && idPattern.test(value) ? Number(value.replace(/^T#/, "")) : value;
	if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0) {
		throw new Error(`${field}: use a positive integer or T#123.`);
	}
	return id;
}

function parseIds(value: unknown, field: string): number[] {
	if (!Array.isArray(value)) throw new Error(`${field}: use an array of task IDs.`);
	return value.map((id) => parseId(id, field));
}

function isUuid(value: unknown): value is string {
	return typeof value === "string" && uuidPattern.test(value);
}

function checkAssignment(value: unknown): void {
	if (value !== undefined && value !== "self" && !isUuid(value)) {
		throw new Error('assignee: use "self" or one team UUID.');
	}
}

function checkFilter(value: unknown, field: string): void {
	if (value === undefined || value === "self" || value === "all") return;
	if (Array.isArray(value) && value.length > 0 && value.every(isUuid)) return;
	throw new Error(`${field}: use "self", "all", or a nonempty array of team UUIDs.`);
}

// Reject invalid raw forms before Pi can coerce a scalar into an array or a non-decimal string into a number.
function beforeCoercion<T>(check: (params: T) => unknown): (args: unknown) => T {
	return (args) => {
		if (args && typeof args === "object" && !Array.isArray(args)) check(args as T);
		return args as T;
	};
}

function createOptions({ blockedBy, ...rest }: Static<typeof createParams>): CreateOptions {
	checkAssignment(rest.assignee);
	return { ...rest, ...(blockedBy === undefined ? {} : { blockedBy: parseIds(blockedBy, "blockedBy") }) };
}

function listOptions(params: Static<typeof listParams>): ListOptions {
	checkFilter(params.assignee, "assignee");
	checkFilter(params.createdBy, "createdBy");
	return params;
}

function getId(params: Static<typeof getParams>): number {
	return parseId(params.taskId);
}

function updateOptions({ taskId, addBlockedBy, removeBlockedBy, ...rest }: Static<typeof updateParams>): UpdateOptions {
	checkAssignment(rest.assignee);
	return {
		...rest,
		taskId: parseId(taskId),
		...(addBlockedBy === undefined ? {} : { addBlockedBy: parseIds(addBlockedBy, "addBlockedBy") }),
		...(removeBlockedBy === undefined ? {} : { removeBlockedBy: parseIds(removeBlockedBy, "removeBlockedBy") }),
	};
}

const taskRef = (id: number) => `T#${id}`;
const oneLine = (text: string) => text.replace(/[\s\x00-\x1f\x7f-\x9f]+/g, " ").trim();
const maxTextBytes = 50 * 1024;
const boundedText = (text: string, fallback: string) => Buffer.byteLength(text) <= maxTextBytes ? text : fallback;

function textResult<T>(text: string, details: T) {
	return { content: [{ type: "text" as const, text }], details };
}

function changeResult(verb: string, change: Change) {
	const count = change.notificationsQueued ?? 0;
	const queued = count > 0 ? ` ${count} notification${count === 1 ? "" : "s"} queued.` : "";
	return textResult(`${verb} ${taskRef(change.id)}.${queued}`, change);
}

function taskLines(tasks: TaskSummary[], showAssignee = false): string {
	return tasks.map(({ id, status, subject, unresolvedBlockers, assignee }) => {
		const who = showAssignee && assignee ? ` [${oneLine(assignee.isSelf ? "self" : (assignee.alias ?? assignee.name))}]` : "";
		const blockers = unresolvedBlockers?.length ? ` (blocked by ${unresolvedBlockers.map(taskRef).join(", ")})` : "";
		return `${taskRef(id)} ${status}${who}: ${oneLine(subject)}${blockers}`;
	}).join("\n");
}

function taskJson({ id, blockedBy, blocks, unresolvedBlockers, ...rest }: TaskDetail): string {
	return JSON.stringify({
		id: taskRef(id), ...rest,
		blockedBy: blockedBy?.map(taskRef), blocks: blocks?.map(taskRef), unresolvedBlockers: unresolvedBlockers?.map(taskRef),
	});
}

/** Agents sent the real brief as a team message after assigning, so the assignee woke twice, first with only a title. */
const BRIEF_GUIDELINE = "When assigning a task to another agent, put the full brief in its description: what to do, why, constraints, how to tell it is done and where results go. The assignment notice wakes the agent and delivers the description, which is enough for it to start. Do not send a separate team message about the same work. When handing off a task you own, update its description in the same TaskUpdate so it stands on its own. Put large material, such as logs or data, in a file and give its path.";

export function registerWorklistTools(pi: ExtensionAPI, getWorklist: (ctx: ExtensionContext) => Worklist): void {
	pi.registerTool({
		name: "TaskCreate",
		label: "Create task",
		description: 'Create a pending task. Assignee defaults to "self". Assigning to another agent notifies them with the description and can wake an idle session; no separate message is needed. Making your task wait on theirs also notifies them.',
		// Pi adds an identical guideline once, so it costs nothing extra beside agentic-team's team_send_message.
		promptGuidelines: ["Give a permanent teammate ownership and decisions, not batches of repetitive items such as labeling, judging or bulk review. Run those as fresh subagents, one context per assignment, with an explicit model, each writing machine-parseable output such as JSON to its own path.", BRIEF_GUIDELINE],
		parameters: createParams,
		prepareArguments: beforeCoercion(createOptions),
		async execute(_id, params, _signal, _onUpdate, ctx) {
			const options = createOptions(params);
			return changeResult("Created", await getWorklist(ctx).create(options));
		},
	});

	pi.registerTool({
		name: "TaskList",
		label: "List tasks",
		description: 'List tasks (defaults: assignee "self", creator "all", status "open" including blocked). Filters combine with AND; UUIDs within a filter with OR.',
		parameters: listParams,
		prepareArguments: beforeCoercion(listOptions),
		async execute(_id, params, _signal, _onUpdate, ctx) {
			const options = listOptions(params);
			const page = await getWorklist(ctx).list(options);
			const showAssignee = options.assignee !== undefined && options.assignee !== "self";
			const lines = taskLines(page.tasks, showAssignee) || "No matching tasks.";
			const text = page.cursor ? `${lines}\nNext cursor: ${JSON.stringify(page.cursor)}` : lines;
			return textResult(boundedText(text, "Page exceeds 50 KiB. Retry with a smaller limit or use TaskGet."), page);
		},
	});

	pi.registerTool({
		name: "TaskGet",
		label: "Get task",
		description: "Get task JSON by ID, including closed tasks. Set history to include events. JSON text is capped at 50 KiB.",
		parameters: getParams,
		prepareArguments: beforeCoercion(getId),
		async execute(_id, params, _signal, _onUpdate, ctx) {
			const id = getId(params);
			const task = await getWorklist(ctx).get(id, params.history);
			const warning = params.history ? "JSON exceeds 50 KiB. Retry without history." : "JSON exceeds 50 KiB; full data is in tool details.";
			return textResult(boundedText(taskJson(task), JSON.stringify({ id: taskRef(id), warning })), task);
		},
	});

	pi.registerTool({
		name: "TaskUpdate",
		label: "Update task",
		description: "Patch supplied fields without calling TaskGet first. Assigning to another agent notifies them with the description and can wake an idle session; no separate message is needed. Any agent may add or remove prerequisites (addBlockedBy/removeBlockedBy) on an open task; the task's assignee and the assignees of its open prerequisites are notified, which can wake them. Other edits are assignee-only. Include a nonempty result to complete or cancel delegated work.",
		promptGuidelines: [BRIEF_GUIDELINE],
		parameters: updateParams,
		prepareArguments: beforeCoercion(updateOptions),
		async execute(_id, params, _signal, _onUpdate, ctx) {
			const options = updateOptions(params);
			return changeResult("Updated", await getWorklist(ctx).update(options));
		},
	});

	pi.registerCommand("tasks", {
		description: "Show your open tasks",
		async handler(_args, ctx) {
			if (!ctx.hasUI) return;
			try {
				const { tasks, cursor } = await getWorklist(ctx).list({ assignee: "self", status: "open" });
				const lines = taskLines(tasks) || "No open tasks.";
				const text = cursor ? `${lines}\nMore open tasks; use TaskList to page.` : lines;
				ctx.ui.notify(boundedText(text, "Open task page exceeds 50 KiB. Use TaskList with a smaller limit."), "info");
			} catch (error) {
				ctx.ui.notify(error instanceof Error ? oneLine(error.message) : "Could not list open tasks.", "error");
			}
		},
	});
}
