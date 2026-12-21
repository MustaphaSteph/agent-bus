# Operator PR merge

`agent-bus autonomy-merge` is a manual CLI command for level 5 projects.
It is not an MCP tool, listener action, or hosted merge service. Local and
Cloud use the same operator machine and its trusted `gh` executable. Use a
GitHub.com identity with write or maintain permission and **no protection
bypass privileges**. Admin identities are rejected.

## Dry run

Inspect the PR, its base, and the full 40-character lowercase head SHA.
Run the approved verification recipe for that revision and task. Obtain
the 64-character lowercase SHA-256 recipe digest independently from your
trusted operator configuration or a known-good verification run. Do not
take the expected digest from PR content or an agent's suggestion.

```sh
agent-bus autonomy-merge --project app --team qa --task-id 7 \
  --repo owner/repo --pr 9 --base main --head "$HEAD_SHA" \
  --recipe unit --digest "$TRUSTED_DIGEST"
```

Omit `--team` for an unteamed task. For Cloud, add both
`--cloud-host https://cloud.example.com` and `--workspace example` on
every invocation. Cloud must confirm operator verification access.
The task must appear in the exact project and team overview.

Without `--approve`, the command reads the overview and GitHub but cannot
merge. An otherwise eligible dry run reports `dry_run: true`, `allowed: false`
and only `Explicit operator approval required.` Inspect the returned paths.
Missing or malformed GitHub evidence can stop the command before a report.

## Approval

To request a real squash merge, repeat the inspected command with
**`--approve <full-inspected-head-sha>`**. The flag must repeat the exact
`--head` value. It applies only to this invocation. There is no saved
approval, automatic retry, admin override, or force option.

- The newest receipt for this exact task and recipe must pass on the pinned
  head with the expected digest. A newer failure, different digest or
  different revision invalidates earlier evidence. Missing receipts block.
- GitHub must report the expected repository, PR, base and head, an open
  non-draft PR, clean mergeability, no auto-merge, and an approved review
  decision. All latest opinionated writer reviews must be human approvals
  on this head from someone other than the PR author.
- The head must have a successful check rollup and at least one context.
  Every check run must have completed successfully and every commit
  status must be successful. Pending, neutral and skipped checks block.
- Files, writer reviews and check contexts must each fit in one complete
  page of up to 100 entries. File counts must match unique paths. Only
  additions and modifications to `README.md` or allowlisted Markdown under
  `docs/` qualify. Copies, deletions and all renames are rejected because
  the inspected file list does not establish both paths. The path gate
  does not replace review of file contents and modes.

The approved invocation reads the overview and GitHub twice, rejects
changes to the PR identity, base commit or path list, and submits one
[GitHub merge request](https://docs.github.com/en/graphql/reference/pulls#mergepullrequest)
with the PR node ID and `expectedHeadOid`. The head pin is enforced at
merge time. The base, reviews, checks and bus policy are separate reads,
not an atomic lock. Keep branch protections and required checks enabled.
If a merge is not confirmed, inspect GitHub before attempting anything else.
