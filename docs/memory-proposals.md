# Milestone memory proposals

Start the participating Local processes with `AGENT_BUS_MEMORY_MAINTENANCE=1`:
the task writer, the UI, and the CLI or MCP server used to read and claim jobs.
The default is off. All processes must use the same bus directory. Restart an
existing MCP server after updating its source build. No client settings are
changed automatically.

Completing a task or approving a review creates a pending job in the same
transaction as the milestone. A note claiming work passed is not an eligible
transition. Nothing scans old conversations, starts a model or changes approved
knowledge. With no participating session, jobs remain pending.

## Read first

Open **Memory proposals** in the Local dashboard or call:

```text
memory_jobs({project:"editor",team:"core",state:"pending",limit:8})
memory_job_get({project:"editor",team:"core",job_id:12})
```

Use the actual IDs returned by the bus. Project, area, and team are exact:
omitting a dimension means NULL, not all teams or projects. Lists contain job
and source IDs, never transcripts or proposals. Use the exclusive
`next_before_id` for older jobs. Open details only when needed. Read evidence
from the relevant task; do not infer verification from a contributor's wording.
The milestone time comes from its source event. Submission time records when
the bus accepted the draft; an unknown historical timestamp stays unknown.

## Propose

1. An explicitly participating session calls `memory_job_update` with
   `action:"claim"`, job ID, current job version, exact scope, `by_agent`, and
   its registered `session_id`. Protect the returned claim token. Local
   registration identifies a session on this machine, not a verified human.
2. Before the five-minute lease expires, submit against the **version returned
   by claim** using `action:"submit"`, the same identity and scope, the token,
   and a proposal. Expired work may be reclaimed. On conflict read the current
   job; never guess a token or assume a prior submission succeeded.
   Expiry does not edit a row on read. To find recoverable work, also inspect
   claimed jobs and their `claim_expires_at`; a pending-only view excludes them.
3. Draft kinds are `fact`, `outcome`, and `procedure`. Provide a short summary
   and 1-8 distinct event IDs including the job's source event. All must belong
   to the same task and scope. Optional fields: `successful_approach`,
   `failed_approach`, repo-relative `file_path`, full `commit` hash. Paths and
   hashes are reports, not proof that a file exists or a commit reached main.

For the CLI, use a private directory outside the repository for claim proof:

```sh
agent-bus memory-jobs --project editor --team core --state pending
agent-bus memory-job-update --action claim --job-id "$JOB" --expected-version "$VERSION" \
  --by-agent "$AGENT" --session-id "$SESSION" --project editor --team core \
  --claim-token-out "$PRIVATE_DIR/job.token"
agent-bus memory-job-update --action submit --job-id "$JOB" --expected-version "$CLAIMED_VERSION" \
  --by-agent "$AGENT" --session-id "$SESSION" --project editor --team core \
  --claim-token-file "$PRIVATE_DIR/job.token" --proposal-file "$PRIVATE_DIR/draft.json"
```

Never put tokens in a proposal, command arguments, or chat. Credential checks
reject common patterns but cannot detect every secret. Submitting a draft
does **not** call `remember` or `knowledge_write`, change a policy or approval,
or verify a test. A human should inspect the evidence before adopting a lesson.

## Review a submitted draft

Open **Memory proposals**, choose **Awaiting review**, and open a draft.
Choose **Keep for this scope** to retain the suggestion for later use, or
**Dismiss proposal** to take it out of the review queue. Both choices keep
the original draft and evidence available in their exact scope. The first
decision wins. If another tab already acted, reload to see the recorded
decision rather than resubmitting against the newer version.

Agents can find reviewed drafts with `memory_jobs({project:"editor",team:"core",review:"keep"})`
or `agent-bus memory-jobs --project editor --team core --review keep`.
The other filters are `unreviewed` and `dismiss`. These match submitted
drafts only. A kept proposal remains reported, unverified content. Neither
choice publishes knowledge, changes a plan, or proves a test passed.
The write is a Local loopback operator action, not a public CLI or MCP tool;
it does not identify a named or independently authenticated human on the machine.

## Publish a lesson

1. Open a kept draft in a named project. Under **Publish a lesson**, choose a
   knowledge key such as `adopted:sqlite-retry` and select **Preview publication**.
2. Check the destination project and team, current revision (if any), lesson
   text, file and source references. Knowledge in this destination is not
   restricted by area. An area-specific draft requires **Share outside this
   area**; leaving it unchecked keeps the draft in its original scope.
3. Choose **Publish to knowledge**. If another operator changed the destination,
   reopen the preview: the earlier revision cannot silently overwrite it.
   A different kept draft can update a published lesson after previewing its
   current revision. The old revision remains readable. A legacy ordinary key
   cannot be converted into a human-published key.

The publication creates an active, searchable `lesson`, not an approved
procedure or a test result. Only this operator path may create publication
keys. A job can publish once. Identical content already current among published
lessons in the same project/team is refused even under another key. This check
is exact, not a semantic search of other memories. If the preview shows
**Already published**, compare the published revision and its sources with
the new proposal's sources. No revision is created and the sources are not
merged. Choosing a different key does not bypass the check.

Agents can read the historical snapshot without loading the whole project:

```text
memory_job_get({project:"editor",team:"core",area:"web",job_id:12})
knowledge_get({project:"editor",team:"core",key:"adopted:sqlite-retry",version:1})
```

Use the key and version actually returned in `adoption`. A published knowledge
revision reports `publication.verification: "reported_only"`. The source
remains in its original scope; there is no automatic move to other projects
or teams, policy change, or authorization to act on its content.
