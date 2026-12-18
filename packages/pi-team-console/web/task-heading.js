// Older bridges sent no breakdown or provider marker. Never infer totals from a partial preview.
function openCounts(agent) {
	if (agent.tasksDone) return null;
	if (agent.taskBreakdown !== undefined) return agent.taskBreakdown;
	if (!agent.tasks || agent.taskItems?.length !== agent.tasks) return null;
	const counts = { inProgress: 0, pending: 0, blocked: 0 };
	for (const item of agent.taskItems) {
		if (item.state === "completed") return null;
		if (item.blockedBy?.length) counts.blocked++;
		else if (item.state === "in_progress") counts.inProgress++;
		else counts.pending++;
	}
	return counts;
}

export function taskHeading(agent) {
	const counts = openCounts(agent);
	if (!counts) {
		const done = agent.tasksDone ? ` · ${agent.tasksDone} done` : "";
		return `Tasks (${agent.tasks} open${done})`;
	}
	const { inProgress, pending, blocked } = counts;
	const detail = [
		inProgress && `${inProgress} in progress`,
		pending && `${pending} pending`,
		blocked && `${blocked} blocked`,
	].filter(Boolean).join(", ");
	const title = `${agent.tasks} open ${agent.tasks === 1 ? "task" : "tasks"}`;
	return detail ? `${title} (${detail})` : title;
}
