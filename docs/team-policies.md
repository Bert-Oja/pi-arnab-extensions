# Team policies and guidelines

A team member is a named Pi session with standing responsibilities. The
registry helps agents find each other; the duties you give them define who
leads, who does the work, and which decisions belong to a person. You can have
more than one lead. For example, a build lead can coordinate releases while an
ML lead owns evaluation.

## Give leads a scope

Tell each lead what outcome it owns, who can help, and when to ask for a
human decision. Give each specialist a concrete remit. A model that is good at
planning may be a good fit for a lead even if another is better suited to most
implementation work. See [Managing token usage](managing-token-usage.md).

An example instruction for a lead:

> You own build reliability. Coordinate with the build and test agents and
> ask for findings, not routine acknowledgments. If people must decide between
> two options, explain the tradeoff and ask the release owner to decide. Do not
> merge or release without the owner’s approval.

## Keep permanent agents for judgment, not volume

A permanent teammate is valuable because it knows its area and keeps track of
the project. Repetitive work, such as labeling, judging or bulk review, wastes
that. It occupies the agent for a long time, earlier items can influence later
ones, and evidence can be lost when the conversation is compacted.

Give repetitive items to fresh subagents instead, one context per assignment,
with the model named explicitly. Have each one write machine-parseable output,
such as JSON at a path set per instance, so results can be collected and
checked automatically. The permanent agent plans the batch, checks the results
and owns the conclusion. The `TaskCreate` and `team_send_message` tools carry
the same reminder.

## Put the brief in the task

When assigning a task to another agent, put the full brief in its description:
what to do, why, constraints, how to tell it is done and where results go. The
assignment notice wakes the agent and delivers the description, which is enough
for it to start. Do not send a separate team message about the same work; the
agent would wake first with the task alone and then again for the brief.

When handing off a task you own, update its description in the same
`TaskUpdate` so it stands on its own. Someone who is not the assignee can only
reassign it, not edit it. Put large material, such as logs or data, in a file
and give its path. A description over 4,000 characters is not included in the
notice; the notice gives its length and asks the agent to read it with
`TaskGet`. The `TaskCreate` and `TaskUpdate` tools carry the same guideline.

## Message the smallest audience that can act

Use `team_search_agents` to find a particular teammate, or `team_list_agents`
to browse the roster. Both show who an agent leads or reports to if you set
group leads in the Console layout. Use `team_send_message` for
one recipient and `team_reply` to answer the sender in the same thread. Use
`team_broadcast` for an explicit group; name the teams or agents involved
instead of using `all: true` out of habit. Messages can interrupt a busy agent
or wake an idle one; do not send a reply just to confirm receipt.

Team tags are for discovery, broadcasts, and Console filters. They do **not**
restrict which agents can message each other. Put role boundaries in duties and
prompts, and rely on OS-level separation if you need an actual isolation
boundary. The [Console's access rules](../packages/pi-team-console/docs/configuration.md#access-who-may-see-and-talk-to-which-agent)
control what **signed-in people** can see or do in the browser; they do not
restrict agent-to-agent messaging or grant agents permission to deploy.

## Escalate decisions, not every update

If an issue needs a person to decide, use `web_request_review` with the
responsible person and a short question, options, and recommendation. Use
`web_highlight` for a result worth finding later that needs no decision. These
tools require a connected Console bridge; otherwise use the agreed review
channel. If two agents disagree and cannot resolve it within their duties,
bring the tradeoff to the responsible person rather than repeatedly messaging
each other.

The registry and inbox do not give agents shared project memory. Use the
project's normal source of truth for decisions and handoffs, or configure a
separate memory extension if you need one.
