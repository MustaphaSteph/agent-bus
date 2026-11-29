# Shared Owner Questions (Source Checkout)

Use a question when an unresolved owner choice affects work. Read active
decisions and existing questions first. Ordinary updates need neither a question
nor another memory entry. These interfaces are not a new published CLI release.

## Workflow

1. `question_list` in the exact project/area/team/repository; default state is
   `open`. Search is literal and also matches explicitly linked duplicate wording.
2. `question_get` to inspect the relevant question, answer, source and history.
   Follow it with `question_follow` rather than asking the owner again.
3. `question_open` for genuinely new information. Choose a stable key. Retrying
   the same key/wording/maker/links returns the existing question, even if answered
   or cancelled; it never silently reopens it. Different wording conflicts.
4. An explicit `duplicate_of` links a new key/wording to one canonical question;
   it must have the same decision maker and task/goal links. Semantic similarity
   never merges questions. Source wording remains in append-only history.
5. Record the answer with `record_decision`, then `question_update` with
   `action: "answer"`, `decision_id` and the current `expected_version`.
   The decision must be active, have the same exact scope/task/goal links, and
   contain a message or external quote attributed to the intended decision maker.
   A summary without source wording cannot answer the question.
6. Re-read on a revision conflict; do not blindly retry with an incremented
   version. Only the requester can cancel. Followers can reopen with a reason.

Local names are not authenticated human identities. An external quote remains
`unverified_external_quote`, even when it resolves a question. `answer_current`
means that the linked answer has not been reopened or superseded, not that an
owner authenticated it or authorized deployment. Keys are scoped record IDs,
not credentials. Do not record secrets.

Question writes require the registered agent's exact project/area/team.
Omitted area/team/repository means unscoped/unteamed/project-level, not wildcard.
An optional `repo_id` requires an existing linked `goal_id`. Question history
keeps its original scope even if a team is later removed; it is not silently
moved into an unteamed question or merged with another question key.
If deletion unscopes its linked decision/task, its answer becomes historical
(`answer_current: false`) with a visible warning; later unteamed replacements
do not reactivate the old team's question.

## CLI

All commands return JSON. For a registered `pm` in project `demo`, team `core`:

```bash
agent-bus question list --project demo --team core --query "environment"
agent-bus question open --project demo --team core --by pm --file question.json
agent-bus question get 1 --project demo --team core
agent-bus question follow 1 --project demo --team core --by reviewer
agent-bus question update --project demo --team core --by pm --file answer.json
```

`question.json`:

```json
{
  "key": "release-environment",
  "question": "Which environment may this task change?",
  "decision_maker": "Owner",
  "task_id": 42
}
```

`answer.json`, after recording a sourced decision with matching links:

```json
{
  "question_id": 1,
  "expected_version": 1,
  "action": "answer",
  "decision_id": 123
}
```

Use `--state all` for historical questions. Lists return `has_more` and
`next_cursor`; continue with `--before-id` and unchanged filters. Detail history
uses `next_event_cursor` with `--before-event-id`. Both default to 20 items and
allow up to 100. Source previews default to 240 characters; explicitly expand
relevant quotes with `--source-preview-chars 16000`.

## Notifications and UI

Answer/cancel/reopen changes enqueue concise ID/state notices in the ordinary
inbox for followers and the linked task's current owner/pending assignee, excluding
the writer. Recipients must still be active in the original project/area/team.
Each notice includes ready-to-use `question_get` arguments, including the
repository when applicable, but no answer quote. Opening/following a question does not start a
listener, send another human request or prove anyone has read it.

Superseding a decision reopens questions answered by that decision in the same
transaction, increments their revision, preserves the old answer, and queues
notices. It does not automatically apply the replacement answer or stop a task.

**Knowledge > Owner questions** shows scoped pending/history lists, exact
wording, provenance, linked answer and events. **New question** works in an empty
project without registering an agent. Open a question to answer, cancel or reopen
it. Answers keep your exact wording separate from their short decision summary;
the decision and question update are saved in one transaction.

These loopback-only controls use the reserved `human:local-ui` principal and
`local_operator_reported` provenance. The source author is **Local operator**,
not the intended decision maker: this is not authenticated identity, task
approval or permission to deploy. Agents cannot register as this principal or
submit this source kind through the ordinary decision/question tools.

Replacing another recorder's answer or cancelling another requester's question
requires explicit operator override. The previous decision, exact source and
override event remain inspectable. An answer checks both question revision and
current decision lineage before saving. A conflict preserves the draft and
offers **Inspect latest**; loading the latest form requires explicitly discarding
that draft. Switching project/team clears the editor; delayed responses cannot
replace the new scope's view, and an already submitted write stays in its original
scope. The project brief now shows bounded open-question previews with scoped
lookups. This is separate from automatic wake-packet delivery.

## Blocking tasks

A contextual `task_id` does not restrict progress. At creation, provide
`blocking_task_ids` only when specific tasks must wait for this answer. A
requester or holder (or the Local operator) can link up to 32 distinct,
nonterminal tasks in the same project, area and team. Retries and duplicate
aliases must retain the same set; ordering does not matter.

For those tasks, an open question or a historical answer rejects completion,
review approval and manager sign-off. A current answer or cancellation releases
the gate. Negative reviews and ongoing work remain possible. Supersession or
reopening restores the gate without rewriting finished tasks. The final report
flags unresolved links on the tasks it covers. In `question_list`, use `task_id`
for informational links or `blocking_task_id` for explicit gates (CLI:
`--blocking-task`). Both use the original question scope.
For a task-first lookup, `task_result.pending_owner_questions` includes exact
`question_get` arguments, not answer text. `has_more_owner_questions` indicates
when the related-row limit omitted questions.
If a linked task changes scope, the gate stays closed. Its new scope sees a
redacted risk (`question_id: null`), not the original question or its lookup.
Reconcile or cancel the dependency in the question's original scope.
