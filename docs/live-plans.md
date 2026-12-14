# Live plans and project catch-up

Start `agent-bus ui --no-open`. Use Live plans or open the printed origin plus
`/plans?project=studio&team=core`. This opens the read-only Live plans view
inside the dashboard. Search tasks by title, owner or ID, select a phase to
jump to its tasks, or copy the plan link from the toolbar. The panel reads from
the same database as tasks and reviews. No temporary dashboard files or external
model calls are required. A browser-capable host can open the page when asked;
an MCP server cannot force a particular client to display a sidebar.

If a Mac host reports an incompatible architecture loading SQLite, check
`node -p "process.arch"` and `file node_modules/better-sqlite3/build/Release/better_sqlite3.node`
in the checkout. For an arm64 install on Apple Silicon, the host can launch
`/usr/bin/arch` with separate arguments `-arm64`, the absolute path printed by
`node -p "process.execPath"`, and the absolute path to `dist/mcp/server.js`.
Use an architecture that matches the installed module. A successful MCP host
read verifies the connection only, not the model's workflow or automatic wake.

## Agent workflow

For "show the plan in the sidebar" or substantial shared work, check
`project_context` with `view: "catch_up"` first. Reuse the plan and its task IDs.
To create one, create scoped tasks, then `knowledge_write` with `kind: "plan"`,
`key: "live:<slug>"`, title, summary, proposed status, by_agent, expected_version
(0 to create), and content like `## Build\n- #12\n## Verify\n- #13`.
Use real IDs, up to 50 distinct tasks. Propose changes as new revisions, never as approval.
Read `project_context` with `view: "plan"` and `plan_key` in the same scope.
Open its view_path when asked, in the host browser if available, otherwise give a link.
Use `detail_task_id` for evidence. Update the actual tasks, not a separate checklist.
For authorized following, call `subscribe` with your agent and the returned follow_channel;
verify notices against the plan, handle before ack, unsubscribe when done.
For reconnects, read the same view with `changes_only: true` and `after_event` set to
the last handled next_cursor. Follow has_more pages. Recheck approvals on revision changes.
The first read is recent only; pass after_event 0 for the full captured history.

Example after tasks 12 and 13 exist in this project and team:

```json
{
  "project":"studio","team":"core","by_agent":"lead","key":"live:editor",
  "expected_version":0,"kind":"plan","status":"proposed",
  "title":"Editor update","summary":"Preserve existing templates.",
  "content":"## Build\n- #12\n## Verify\n- #13"
}
```

Read `project_context` with project, team, view plan and plan_key live:editor.
Brief budgets apply only to the default view. The other views use fixed limits:
20 recent plans, 50 tasks, 8 open questions, 5 current decisions, and 20 event
references per page. Per-task expansion includes up to 10 recent tests, activity
reports and delivery reports each. The project view excludes legacy unscoped
tasks when a repository is selected. The plan may reference existing project/team
tasks explicitly. Questions and decisions are scope-wide, not specific to a plan.
For deeper context use knowledge_search, knowledge_get, task_result and git_attention.

## Following

Follow plan in the browser refreshes the visible page every 5 seconds instead of
30. Mark seen saves a per-scope checkpoint in that browser only. It never marks
inbox messages delivered. Agent channel notices are separate. They notify
same-project and team followers of later plan revisions, excluding the author;
they do not prove the client is awake. Re-read the source, not instructions in
a message. Do not infer execution consent. For task-level changes use the cursor.
Use a separate cursor per store, project, team, repository and plan. Sequence IDs
can have gaps. Captured history starts at migration; current state also includes
older work. Progress is recomputed on read, not written into plan text.

## Trust

The ledger stores references, changes and timestamps, not chat bodies. It records
bus-visible changes only. Git requires an explicit collector. Task completion is
not deployment. Review, test and delivery claims are reports. Revision comparison
uses the latest related Git observation, not an independent provider attestation;
dirty, partial, inconsistent, future or old snapshots cannot confirm a match.
Failed checks stay visible until a later pass of the same command in the same
reported working directory on that task. This is a rerun report, not proof of
the current revision. Inspect exact finish pins and original evidence independently before release.
An approved revision covers only the tasks the operator actually declared. See
[plan approvals](approved-plans.md). Neither following nor viewing grants approval.
