const exact = { type: "string", minLength: 1, maxLength: 128 };
export const gitAttentionTool = {
  name: "git_attention",
  description: "Review reported Git work that may need recovery without touching Git. Required: exact project/team/repo and target_ref; select worktrees, expired_reservations or completed_tasks. Missing evidence is unknown, stale is not abandoned, and ahead means ahead of a cached upstream, not unpushed. Next: inspect the cited task/attempt/delivery or explicitly request fresh collection/recovery review. Continue even empty scanned pages when has_more; preserve filters and retry an oversized item with required_chars. No repair, release, reassignment, fetch, merge, push or deletion is performed or authorized.",
  annotations: { readOnlyHint: true },
  inputSchema: {
    type: "object", additionalProperties: false,
    required: ["project", "repo_id", "target_ref"],
    properties: {
      project: exact, team: { ...exact, description: "Omission means unteamed, not all teams" }, repo_id: exact,
      target_ref: { type: "string", minLength: 1, maxLength: 300, description: "Exact integration target; never mix targets" },
      section: { type: "string", enum: ["worktrees", "expired_reservations", "completed_tasks"], default: "worktrees" },
      stale_after_ms: { type: "integer", minimum: 1000, maximum: 604800000, default: 300000 },
      limit: { type: "integer", minimum: 1, maximum: 50, default: 20 },
      budget_chars: { type: "integer", minimum: 512, maximum: 64000, default: 12000, description: "Serialized items character budget, not tokens" },
      before_cursor: { type: "string", minLength: 1, maxLength: 100, pattern: "^ga1:[1-9][0-9]{0,15}:[a-f0-9]{64}$", description: "Opaque next_cursor; preserve scope, section, target and freshness" },
    },
  },
};
