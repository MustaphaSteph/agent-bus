const text = { type: "string", minLength: 1, maxLength: 128 };
const name = { type: "string", pattern: "^[A-Za-z0-9_.-]{1,64}$", minLength: 1, maxLength: 64 };
const scope = {
  project: { ...text, description: "Exact project, never a wildcard; no control characters or surrounding whitespace." },
  team: { ...text, description: "Exact team; omission means unteamed." },
  area: { ...text, description: "Exact area; omission means unscoped." },
};
export const receiverCheckTools = [
  {
    name: "receiver_check_start",
    description: "Opt-in receiving-path diagnostic. Sends one harmless challenge through the normal inbox; may consume a host/model turn. Only native reply plus acknowledgement before the deadline can pass. A pass is historical path evidence, not model identity, current listening or automatic wake proof.",
    inputSchema: { type: "object", additionalProperties: false, properties: {
      ...scope, by_agent: name, agent: name,
      receiving_mode: { enum: ["claude-channel", "codex-listen"], description: "Requested setup, not verified vendor or model identity." },
      request_id: { type: "string", format: "uuid", description: "Stable UUID for identical retries only." },
      allow_model_turn: { const: true, type: "boolean", description: "Explicit opt-in required. Caller assertion, not authenticated owner consent." },
      ttl_s: { type: "integer", minimum: 10, maximum: 300, default: 120, description: "Proof deadline only; expiration does not cancel the queued message." },
    }, required: ["project", "by_agent", "agent", "receiving_mode", "request_id", "allow_model_turn"] },
  },
  {
    name: "receiver_check_get",
    description: "Read one exact-scope receiving-path check without claiming messages or renewing presence. Session changes make old results stale. A timely past pass is not live readiness, model identity or proof of an idle-session wake.",
    annotations: { readOnlyHint: true },
    inputSchema: { type: "object", additionalProperties: false, properties: {
      ...scope, check_id: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
    }, required: ["project", "check_id"] },
  },
];
