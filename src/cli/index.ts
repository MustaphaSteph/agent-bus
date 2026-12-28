#!/usr/bin/env node
import type { DoneCheckInput, TaskBriefInput } from "../core/task-brief.js";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { Command } from "commander";
import kleur from "kleur";
import {
  ack,
  acknowledgeTask,
  askTeam,
  cancelTask,
  checkScopeConflicts,
  createTask,
  delegate,
  delegateTeam,
  deleteTeam,
  directory,
  finalReport,
  handoffTask,
  getMessage,
  getTask,
  inbox,
  inboxPreviews,
  inboxStatus,
  listDecisions,
  listMemories,
  listTasks,
  listTaskEvents,
  listTestResults,
  AREA_WILDCARD,
  askAsync,
  MAX_INBOX_WAIT_S,
  pinMemory,
  projectBoard,
  PROJECT_WILDCARD,
  recentMessages,
  replyThread,
  register,
  removeAgent,
  recordDecision,
  recordTaskEvent,
  recordTestResult,
  remember,
  reviewGate,
  send,
  sendTeam,
  setAgentStatus,
  setPaused,
  sessionBrief,
  sleepAgent,
  submitReview,
  wakeAgent,
  whois,
  waitForAgents,
  waitForTask,
  taskResult,
  teamBoard,
  TEAM_WILDCARD,
  updateTask,
  messageStatus,
  whyNoReply,
  type MessagePriority,
  type TaskState,
} from "../bus.js";
import { dbPath } from "../util/paths.js";
import { packageVersion } from "../util/package-info.js";
import {
  configuredAreas,
  deriveScope,
  scopeConfigPath,
  writeScopeConfig,
} from "../util/project.js";
import { parseSince, printActivity, printCockpit, printNow } from "./coordination.js";
import { registerCloudCommands } from "./cloud.js";
import { registerAutonomy } from "./autonomy.js";
import { registerAutonomyMerge } from "./autonomy-merge.js";
import { registerLocalWakeCommands } from "./wake/commands.js";
import { joinWithAutoWake, autoWakeStatus } from "./wake/auto-wake.js";
import { registerProjectContextCommands } from "./project-context.js";
import { registerHistoryCommands } from "./history.js";
import { registerThreadDigest } from "./thread-digest.js";
import { registerWorkAttempts } from "./work-attempts.js";
import { registerApprovedPlanCommands } from "./approved-plans.js";
import { registerMemoryJobs } from "./memory-jobs.js";
import { registerSetupCommands } from "./setup.js";
import { formatMessage, previewText } from "./format.js";
import { installHook, uninstallHook } from "./install-hook.js";
import { doneTasks, kanban, taskDetail } from "./kanban.js";
import { listenPrompt } from "./listen-prompt.js";
import { markListening, unmarkListening } from "./listener-marker.js";
import { pollInbox } from "./poll-inbox.js";
import { resolveScopeOptions, scopeBanner } from "./project-scope.js";
import { teamChat } from "./team-chat.js";
import { tasks } from "./tasks.js";
import { startUi } from "./ui.js";
import { watch } from "./watch.js";
import { BusError } from "../util/errors.js";
import { describeClaim, runLocalListener } from "./local-listen.js";
import { decisionSourceSchema } from "../core/decisions.js";
import { messageWorkSchema, type MessageWorkPreview } from "../core/message-work.js";
import { compactWork, withWorkPreview } from "./message-work.js";

function workSuffix(work?: MessageWorkPreview | null) {
  return work ? "\n  " + compactWork(work) : "";
}

const program = new Command();
program
  .name("agent-bus")
  .description("Local message bus for Claude Code, Codex and other MCP agents.")
  .version(packageVersion());

registerCloudCommands(program);
registerAutonomy(program);
registerAutonomyMerge(program);
registerLocalWakeCommands(program);
registerProjectContextCommands(program);
registerHistoryCommands(program);
registerThreadDigest(program);
registerWorkAttempts(program);
registerApprovedPlanCommands(program);
registerMemoryJobs(program);
registerSetupCommands(program);

function normalizeTeamOption(value: string | undefined): string | undefined {
  return value === "all" ? TEAM_WILDCARD : value;
}

function formatCapabilityGroups(capabilities: string[], maxPerGroup = 4): string {
  if (capabilities.length === 0) return "";
  const groups = new Map<string, string[]>();
  const seen = new Set<string>();
  for (const cap of capabilities) {
    if (seen.has(cap)) continue;
    seen.add(cap);
    const [prefix, ...rest] = cap.split(":");
    const key = rest.length > 0 && prefix ? prefix : "cap";
    const value = rest.length > 0 ? rest.join(":") : cap;
    const values = groups.get(key) ?? [];
    values.push(value);
    groups.set(key, values);
  }
  return [...groups.entries()]
    .map(([key, values]) => {
      const shown = values.slice(0, maxPerGroup).join(",");
      const more = values.length > maxPerGroup ? `,+${values.length - maxPerGroup}` : "";
      return `${key}:${shown}${more}`;
    })
    .join(" ");
}

const collect = (value: string, previous: string[] = []): string[] => [...previous, value];

function briefFromOptions(opts: { request?: string; goal?: string; doneWhen?: string[]; limits?: string[]; known?: string[]; unsure?: string[]; small?: boolean }): TaskBriefInput | undefined {
  const { request, goal, doneWhen, limits, known, unsure, small } = opts;
  if ([request, goal, doneWhen, limits, known, unsure, small].every((value) => value === undefined)) return undefined;
  if (!goal || !doneWhen) throw new Error("a brief needs --goal and at least one --done-when");
  return { user_request: request, goal, done_when: doneWhen, limits, known, unsure, small };
}

/** "1: what I checked" -> done_check entry. */
function parseProof(value: string, previous: DoneCheckInput = []): DoneCheckInput {
  const match = /^\s*(\d{1,2})\s*:\s*(\S[\s\S]*)$/.exec(value);
  if (!match) throw new Error("--proof must look like \"1: what you checked and saw\"");
  return [...previous, { item: Number(match[1]), met: "yes", proof: match[2]! }];
}

function phaseImpliesWorking(phase: string): boolean {
  const normalized = phase.trim().toLowerCase().replace(/[\s-]+/g, "_");
  return ["planning", "editing", "implementation", "testing", "test", "qa", "verification", "verify", "review", "reviewing"].includes(normalized);
}

function moveTaskPhase(taskId: number, by: string, phase: string, message?: string): void {
  const task = getTask(taskId);
  const nextState =
    phaseImpliesWorking(phase) && (task.state === "claimed" || task.state === "blocked")
      ? "working"
      : undefined;
  updateTask({
    agent: by,
    task_id: taskId,
    state: nextState as never,
    phase,
  });
  const event = recordTaskEvent({
    by_agent: by,
    task_id: taskId,
    event_type: "phase",
    phase,
    message: message ?? `phase -> ${phase}`,
  });
  console.log(`${kleur.green("moved")} task #${taskId} phase=${phase} event #${event.id}`);
}

function completeTask(taskId: number, by: string, result: string, proof?: DoneCheckInput): void {
  const done = updateTask({
    agent: by,
    task_id: taskId,
    done_check: proof,
    state: "completed",
    phase: "done",
    result,
    final_answer: result,
  });
  const event = recordTaskEvent({
    by_agent: by,
    task_id: taskId,
    event_type: "result",
    phase: "done",
    message: result,
  });
  console.log(`${kleur.green("completed")} task #${done.id} event #${event.id}`);
}

function notifyDesktop(title: string, body: string): void {
  if (process.platform !== "darwin") return;
  const safeTitle = title.replace(/"/g, '\\"');
  const safeBody = body.replace(/"/g, '\\"');
  try {
    execFileSync("osascript", ["-e", `display notification "${safeBody}" with title "${safeTitle}"`], { stdio: "ignore" });
  } catch {
    // Notification is best-effort; the wait result still prints to stdout.
  }
}

function runText(command: string, args: string[], cwd = process.cwd()): string | null {
  try {
    return execFileSync(command, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 10_000 }).trim();
  } catch {
    return null;
  }
}

function readMaybe(path: string): string | null {
  try {
    return existsSync(path) ? readFileSync(path, "utf8") : null;
  } catch {
    return null;
  }
}

program
  .command("watch")
  .description("Live tail messages for the current project")
  .option("--interval <ms>", "poll interval in ms", "250")
  .option("--project <name>", "project scope (default current repo; use 'all' for global)")
  .option("--area <name>", "area scope from .agent-bus.json (use 'all' for every area)")
  .option("--team <name>", "team scope (use 'all' for every team)")
  .option("--global", "show every project and area")
  .action(async (opts: { interval: string; project?: string; area?: string; team?: string; global?: boolean }) => {
    const scope = opts.global === true ? { project: "all", area: "all", team: "all" } : { project: opts.project, area: opts.area, team: opts.team };
    const resolved = resolveScopeOptions(scope.project, scope.area, scope.team);
    await watch({
      intervalMs: Number(opts.interval),
      strict: opts.global !== true,
      ...resolved,
    });
  });

program
  .command("log")
  .description("Show the most recent messages and exit")
  .option("-n, --last <count>", "how many to show", "50")
  .option("--project <name>", "project scope (default current repo; use 'all' for global)")
  .option("--area <name>", "area scope from .agent-bus.json (use 'all' for every area)")
  .option("--team <name>", "team scope (use 'all' for every team)")
  .action((opts: { last: string; project?: string; area?: string; team?: string }) => {
    const scope = resolveScopeOptions(opts.project, opts.area, opts.team);
    const banner = scopeBanner(scope);
    if (banner) console.log(banner);
    const msgs = recentMessages({ limit: Number(opts.last), ...scope });
    if (msgs.length === 0) {
      console.log(kleur.gray("(no messages yet)"));
      return;
    }
    for (const m of msgs) console.log(formatMessage(m));
  });

program
  .command("team-chat")
  .description("Show, send, or watch messages scoped to one team")
  .requiredOption("--team <name>", "team scope")
  .option("--project <name>", "project scope (default current repo; use 'all' for global)")
  .option("--area <name>", "area scope from .agent-bus.json (use 'all' for every area)")
  .option("-n, --last <count>", "how many recent messages to show", "50")
  .option("--since-id <id>", "only show messages with id > this")
  .option("--threads", "show one summary row per thread instead of every message")
  .option("--watch", "keep running after the snapshot and print new messages")
  .option("--interval <ms>", "watch poll interval in ms", "250")
  .option("--from <agent>", "sender agent when sending a message")
  .option("--message <text>", "message body to send before showing chat")
  .option("--thread <id>", "existing thread id for the sent message")
  .option("--include-self", "also send to the sender when sending")
  .option("--show-log", "after sending, also print the recent team chat snapshot")
  .argument("[message]", "message body to send before showing chat")
  .action(async (message: string | undefined, opts: {
    team: string;
    project?: string;
    area?: string;
    last: string;
    sinceId?: string;
    threads?: boolean;
    watch?: boolean;
    interval: string;
    from?: string;
    message?: string;
    thread?: string;
    includeSelf?: boolean;
    showLog?: boolean;
  }) => {
    await teamChat(message, opts);
  });

program
  .command("ui")
  .description("Start the local Agent Bus Cockpit web UI")
  .option("--host <host>", "host to bind", "127.0.0.1")
  .option("--port <port>", "port to bind", "8787")
  .option("--project <name>", "project scope (default current repo; use 'all' for global)")
  .option("--area <name>", "area scope from .agent-bus.json (use 'all' for every area)")
  .option("--team <name>", "team scope (use 'all' for every team)")
  .option("--no-open", "do not open the browser automatically")
  .action(async (opts: { host: string; port: string; project?: string; area?: string; team?: string; open?: boolean }) => {
    await startUi({
      host: opts.host,
      port: Number(opts.port),
      project: opts.project,
      area: opts.area,
      team: opts.team,
      open: opts.open,
    });
  });

program
  .command("activity")
  .description("Show a chronological activity timeline for a project, area, or team")
  .option("-n, --last <count>", "maximum activity rows", "50")
  .option("--since <time>", "ms epoch or duration like 30m, 2h, 1d")
  .option("--project <name>", "project scope (default current repo; use 'all' for global)")
  .option("--area <name>", "area scope from .agent-bus.json (use 'all' for every area)")
  .option("--team <name>", "team scope (use 'all' for every team)")
  .action((opts: { last: string; since?: string; project?: string; area?: string; team?: string }) => {
    printActivity({
      ...resolveScopeOptions(opts.project, opts.area, opts.team),
      limit: Number(opts.last),
      sinceMs: parseSince(opts.since),
    });
  });

program
  .command("cockpit")
  .description("Show coordinator next actions for a project, area, or team")
  .option("-n, --last <count>", "maximum items per section", "20")
  .option("--project <name>", "project scope (default current repo; use 'all' for global)")
  .option("--area <name>", "area scope from .agent-bus.json (use 'all' for every area)")
  .option("--team <name>", "team scope (use 'all' for every team)")
  .action((opts: { last: string; project?: string; area?: string; team?: string }) => {
    printCockpit({
      ...resolveScopeOptions(opts.project, opts.area, opts.team),
      limit: Number(opts.last),
    });
  });

program
  .command("now")
  .description("Update an agent's current status and optional task phase/progress")
  .requiredOption("--agent <name>", "agent name")
  .option("--task <id>", "active task id")
  .option("--phase <name>", "task phase, e.g. planning, editing, testing, review")
  .option("--note <text>", "progress note to record on the task")
  .option("--status <status>", "idle, working, blocked, waiting_review, or sleeping")
  .action((opts: { agent: string; task?: string; phase?: string; note?: string; status?: string }) => {
    printNow({
      agent: opts.agent,
      taskId: opts.task ? Number(opts.task) : undefined,
      phase: opts.phase,
      note: opts.note,
      status: opts.status,
    });
  });

program
  .command("whois")
  .description("List registered agents")
  .option("--project <name>", "project scope (default current repo; use 'all' for global)")
  .option("--area <name>", "area scope from .agent-bus.json (use 'all' for every area)")
  .option("--team <name>", "team scope")
  .action((opts: { project?: string; area?: string; team?: string }) => {
    const scope = resolveScopeOptions(opts.project, opts.area);
    const banner = scopeBanner(scope);
    if (banner) console.log(banner);
    const agents = directory({ ...scope, team: opts.team });
    if (agents.length === 0) {
      console.log(kleur.gray("(no agents registered)"));
      return;
    }
    for (const a of agents) {
      const groupedCaps = formatCapabilityGroups(a.capabilities);
      const caps = groupedCaps ? ` [${groupedCaps}]` : "";
      const projectChip = a.project ? ` {${a.project}}` : " {no-project}";
      const areaChip = a.area ? `/${a.area}` : "";
      const teamChip = a.team ? ` team=${a.team}` : "";
      const role = a.role ? ` role=${a.role}` : "";
      const active = a.active_task_id ? ` task=#${a.active_task_id}` : "";
      const listening = a.listening ? " listening" : "";
      const bus = a.bus_version ? ` bus=${a.bus_version}` : " bus=pre-0.30";
      const paused = a.paused ? kleur.red(" (paused)") : "";
      console.log(`${kleur.bold(a.name)}${kleur.gray(caps)}${kleur.gray(projectChip + areaChip + teamChip + role + active + bus + listening)}${paused}  ${kleur.gray(`${a.status}/${a.presence}, seen ${a.age_s}s ago`)}`);
    }
  });

program
  .command("remove-member <agent>")
  .alias("remove-agent")
  .description("Remove an agent from the live roster while preserving message/task history")
  .option("--release-tasks", "reopen active tasks held by this agent")
  .option("--force", "force cleanup; currently equivalent to --release-tasks for active work")
  .action((agent: string, opts: { releaseTasks?: boolean; force?: boolean }) => {
    const result = removeAgent({
      name: agent,
      release_tasks: opts.releaseTasks,
      force: opts.force,
    });
    console.log(`${kleur.green("removed")} ${result.removed_agent.name}`);
    if (result.released_tasks.length > 0) {
      console.log(`released tasks: ${result.released_tasks.map((id) => `#${id}`).join(", ")}`);
    }
    if (result.subscriptions_deleted > 0) {
      console.log(`deleted subscriptions: ${result.subscriptions_deleted}`);
    }
    console.log(kleur.gray("message/task history was preserved"));
  });

program
  .command("scope")
  .description("Show the project/area derived from the current directory")
  .action(() => {
    const scope = deriveScope();
    console.log(JSON.stringify({ ...scope, config: scopeConfigPath() }, null, 2));
  });

program
  .command("areas")
  .description("List areas from .agent-bus.json")
  .action(() => {
    const areas = configuredAreas();
    if (Object.keys(areas).length === 0) {
      console.log(kleur.gray("(no areas configured)"));
      return;
    }
    for (const [name, patterns] of Object.entries(areas)) {
      console.log(`${kleur.bold(name)} ${kleur.gray(patterns.join(", "))}`);
    }
  });

program
  .command("init")
  .description("Create a .agent-bus.json scope config")
  .option("--project <name>", "project name (default derived from cwd)")
  .option("--areas <list>", "optional comma-separated area names")
  .option("--force", "overwrite existing config")
  .action((opts: { project?: string; areas?: string; force?: boolean }) => {
    const existing = scopeConfigPath();
    if (existing && opts.force !== true) {
      throw new Error(`${existing} already exists; pass --force to overwrite`);
    }
    const project = opts.project ?? deriveScope().project ?? "project";
    const areas = Object.fromEntries(
      (opts.areas ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .map((area) => [area, [`${area}/**`]]),
    );
    const path = writeScopeConfig({
      project,
      areas,
      routing: { default: "same-area", managerAreas: ["pm"] },
      hooks: {},
    });
    console.log(`${kleur.green("created")} ${path}`);
  });

const teamCommand = program
  .command("team")
  .description("Team topology helpers");

teamCommand
  .command("init <areas...>")
  .description("Create .agent-bus.json with neutral area scopes")
  .option("--project <name>", "project name (default derived from cwd)")
  .action((areas: string[], opts: { project?: string }) => {
    const project = opts.project ?? deriveScope().project ?? "project";
    const path = writeScopeConfig({
      project,
      areas: Object.fromEntries(areas.map((area) => [area, [`${area}/**`]])),
      routing: { default: "same-area", managerAreas: ["pm"] },
      hooks: {},
    });
    console.log(`${kleur.green("created")} ${path}`);
    console.log(`project=${project}`);
    console.log(`areas=${areas.join(", ") || "-"}`);
    console.log("Agent names, roles, and task strategy are controlled by your sessions.");
  });

teamCommand
  .command("init-folder")
  .description("Create a neutral .agent-bus.json for one separated project folder")
  .option("--project <name>", "unique project name for this folder (default derived from cwd)")
  .option("--area <name>", "area/lane for this folder", "app")
  .option("--force", "overwrite existing .agent-bus.json")
  .action((opts: { project?: string; area: string; force?: boolean }) => {
    const existing = scopeConfigPath();
    if (existing && opts.force !== true) {
      throw new Error(`${existing} already exists; pass --force to overwrite`);
    }
    const project = opts.project ?? deriveScope().project ?? "project";
    const area = opts.area.trim() || "app";
    const path = writeScopeConfig({
      project,
      area,
      routing: { default: "same-area", managerAreas: ["pm"] },
      hooks: {},
    });
    console.log(`${kleur.green("created")} ${path}`);
    console.log("");
    console.log(kleur.bold("Project scope:"));
    console.log(`  project=${project} area=${area}`);
    console.log("");
    console.log("Open any agent session in this folder and register it with this project/area.");
    console.log("Use task modes, file scopes, and review gates according to your own workflow.");
  });

program
  .command("doctor")
  .description("Read-only health check for CLI, scope, agents, skills, and release readiness")
  .option("--json", "print raw JSON")
  .action((opts: { json?: boolean }) => {
    const scope = deriveScope();
    const agents = directory({ project: scope.project ?? undefined, area: scope.area ?? undefined });
    const stale = agents.filter((a) => a.presence === "stale").length;
    const currentVersion = packageVersion();
    const npmLatest = runText("npm", ["view", "@agent-bus-connect/cli", "version"]);
    const gitRoot = runText("git", ["rev-parse", "--show-toplevel"]);
    const gitAheadBehind = gitRoot ? runText("git", ["rev-list", "--left-right", "--count", "origin/main...HEAD"], gitRoot) : null;
    const [behind = null, ahead = null] = gitAheadBehind?.split(/\s+/) ?? [];
    const skillPaths = [
      join(homedir(), ".codex", "skills", "agent-bus", "SKILL.md"),
      join(homedir(), ".claude", "skills", "agent-bus", "SKILL.md"),
    ];
    const skills = skillPaths.map((path) => {
      const content = readMaybe(path);
      return {
        path,
        exists: content !== null,
        requires_current: content?.includes(`agent-bus-mcp >= ${currentVersion}`) ?? false,
      };
    });
    const pluginSyncPath = gitRoot ? join(dirname(gitRoot), "agent-bus-plugins", ".sync-version") : null;
    const pluginSync = pluginSyncPath ? readMaybe(pluginSyncPath) : null;
    const sessionVersionWarnings = agents
      .filter((agent) => agent.bus_version === null || agent.bus_version !== currentVersion)
      .map((agent) => ({
        name: agent.name,
        bus_version: agent.bus_version,
        hint: agent.bus_version === null ? "pre-0.30 or not stamped; restart to update" : `running ${agent.bus_version}; restart to use ${currentVersion}`,
      }));
    const result = {
      cli_version: currentVersion,
      npm_latest: npmLatest,
      db: dbPath(),
      scope: { project: scope.project ?? null, area: scope.area ?? null, config: scopeConfigPath() ?? null },
      areas: Object.keys(configuredAreas()),
      agents: { total: agents.length, stale, version_warnings: sessionVersionWarnings },
      git: {
        root: gitRoot,
        ahead: ahead === null ? null : Number(ahead),
        behind: behind === null ? null : Number(behind),
        warning: ahead !== null && Number(ahead) > 0 ? "local branch is ahead of origin/main; push before plugin sync/release" : null,
      },
      skills,
      plugin_sync: pluginSyncPath ? { path: pluginSyncPath, exists: pluginSync !== null, content: pluginSync } : null,
    };
    if (opts.json === true) {
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    console.log(`db: ${result.db}`);
    console.log(`cli: ${result.cli_version}${result.npm_latest ? ` (npm latest ${result.npm_latest})` : ""}`);
    console.log(`scope: project=${scope.project ?? "-"} area=${scope.area ?? "-"}`);
    console.log(`config: ${scopeConfigPath() ?? "-"}`);
    console.log(`agents: ${agents.length} (${stale} stale, ${sessionVersionWarnings.length} version warning${sessionVersionWarnings.length === 1 ? "" : "s"})`);
    for (const warning of sessionVersionWarnings.slice(0, 10)) {
      console.log(kleur.yellow(`  ${warning.name}: ${warning.hint}`));
    }
    console.log(`areas: ${Object.keys(configuredAreas()).join(", ") || "-"}`);
    if (result.git.root) {
      console.log(`git: ${result.git.root} ahead=${result.git.ahead ?? "-"} behind=${result.git.behind ?? "-"}`);
      if (result.git.warning) console.log(kleur.yellow(`  ${result.git.warning}`));
    }
    console.log(kleur.bold("skills:"));
    for (const skill of skills) {
      const state = !skill.exists ? kleur.red("missing") : skill.requires_current ? kleur.green("current") : kleur.yellow("drift");
      console.log(`  ${state} ${skill.path}`);
    }
    if (result.plugin_sync) {
      console.log(`plugin sync: ${result.plugin_sync.exists ? result.plugin_sync.path : "not found"}`);
    }
  });

program
  .command("listen")
  .description("Long-running local inbox listener")
  .requiredOption("--agent <name>", "agent name")
  .option("--team <name>", "only receive messages for this team (use 'all' for every team)")
  .option("--claim-s <seconds>", "claim window before redelivery", "300")
  .option("--wait-s <seconds>", "blocking inbox wait per poll", "110")
  .action(async (opts: { agent: string; team?: string; claimS: string; waitS: string }) => {
    const team = normalizeTeamOption(opts.team);
    console.log(kleur.bold(`listening as ${opts.agent}${team ? ` team=${team}` : ""}`));
    await runLocalListener({
      receive: () => inbox({
        agent: opts.agent,
        team,
        wait_s: Number(opts.waitS),
        claim_s: Number(opts.claimS),
      }),
      deliver: (message) => {
        console.log(formatMessage(message));
        try {
          // With its own receipt, a lapsed batch cannot acknowledge another listener's newer lease.
          ack({ agent: opts.agent, message_id: message.id, claim_token: message.claim_token });
        } catch (error) {
          if (!(error instanceof BusError) || !["CLAIM_EXPIRED", "CLAIM_RECEIPT_INVALID"].includes(error.code)) throw error;
          console.error(kleur.yellow(`message #${message.id} was not acknowledged: its claim lapsed and it may be delivered again`));
        }
      },
      onError: (error, retryInMs) => console.error(kleur.yellow(
        `listener error: ${error instanceof Error ? error.message : String(error)}; retrying in ${Math.ceil(retryInMs / 1000)}s`)),
    });
  });

program
  .command("wait")
  .description("Block until an agent has a pending message, without consuming it")
  .requiredOption("--agent <name>", "agent inbox to watch")
  .option("--project <name>", "project scope (default current repo; use 'all' for global)")
  .option("--area <name>", "area scope from .agent-bus.json (use 'all' for every area)")
  .option("--team <name>", "only wait for messages for this team (use 'all' for every team)")
  .option("--thread <id>", "only wait for messages in this thread")
  .option("--since-id <id>", "only wait for messages with id > this")
  .option("--timeout-s <seconds>", "total timeout before exit 2; 0 means wait forever", "0")
  .option("--preview-chars <count>", "max content preview chars", "240")
  .option("--notify", "show a macOS desktop notification when a message arrives")
  .option("--json", "print raw JSON")
  .action(async (opts: { agent: string; project?: string; area?: string; team?: string; thread?: string; sinceId?: string; timeoutS: string; previewChars: string; notify?: boolean; json?: boolean }) => {
    const scope = resolveScopeOptions(opts.project, opts.area, opts.team);
    const timeoutS = Math.max(0, Number(opts.timeoutS));
    const started = Date.now();
    let remaining = timeoutS;
    for (;;) {
      const waitS = timeoutS === 0 ? MAX_INBOX_WAIT_S : Math.min(MAX_INBOX_WAIT_S, Math.max(1, remaining));
      const messages = await inboxPreviews({
        agent: opts.agent,
        ...scope,
        thread_id: opts.thread,
        since_id: opts.sinceId ? Number(opts.sinceId) : undefined,
        wait_s: waitS,
        limit: 10,
        preview_chars: Number(opts.previewChars),
      });
      if (messages.length > 0) {
        if (opts.notify === true) {
          const first = messages[0];
          notifyDesktop("agent-bus message", first ? `#${first.id} from ${first.from_agent}` : `${messages.length} new message(s)`);
        }
        if (opts.json === true) {
          console.log(JSON.stringify({ timed_out: false, messages }, null, 2));
        } else {
          console.log(`${kleur.green("message available")} ${messages.length} pending message(s) for ${opts.agent}`);
          for (const message of messages) {
            console.log(`#${message.id} ${message.from_agent} ${message.kind} len=${message.content_length}${message.truncated ? " truncated" : ""}: ${message.content_preview}${workSuffix(message.work_preview)}`);
          }
        }
        return;
      }
      if (timeoutS !== 0) {
        remaining = timeoutS - Math.floor((Date.now() - started) / 1000);
        if (remaining <= 0) {
          const result = { timed_out: true, messages: [] };
          if (opts.json === true) console.log(JSON.stringify(result, null, 2));
          else console.log(kleur.yellow(`timeout: no pending message for ${opts.agent}`));
          process.exitCode = 2;
          return;
        }
      }
    }
  });

program
  .command("inbox-status")
  .description("Show unread, claimed/in-flight, and recent delivered inbox messages without consuming them")
  .requiredOption("--agent <name>", "agent inbox to inspect")
  .option("--project <name>", "project scope (default current repo; use 'all' for global)")
  .option("--area <name>", "area scope from .agent-bus.json (use 'all' for every area)")
  .option("--team <name>", "only inspect messages for this team (use 'all' for every team)")
  .option("--thread <id>", "only inspect messages in this thread")
  .option("--since-id <id>", "only inspect messages with id > this")
  .option("-n, --last <count>", "maximum rows per section", "20")
  .option("--preview-chars <count>", "max content preview chars per message", "240")
  .option("--json", "print raw JSON")
  .action((opts: { agent: string; project?: string; area?: string; team?: string; thread?: string; sinceId?: string; last: string; previewChars: string; json?: boolean }) => {
    const scope = resolveScopeOptions(opts.project, opts.area, opts.team);
    const status = inboxStatus({
      agent: opts.agent,
      ...scope,
      thread_id: opts.thread,
      since_id: opts.sinceId ? Number(opts.sinceId) : undefined,
      limit: Number(opts.last),
    });
    if (opts.json === true) {
      console.log(JSON.stringify(status, null, 2));
      return;
    }
    const requestedPreview = Number(opts.previewChars);
    const maxPreview = Number.isFinite(requestedPreview) && requestedPreview >= 0 ? requestedPreview : 240;
    const oneLine = (message: typeof status.unread[number]): string =>
      `#${message.id} ${message.from_agent}: ${previewText(message.content, maxPreview)}${workSuffix(message.work_preview)}`;
    console.log(status.summary);
    console.log(kleur.bold("Unread:"));
    console.log(formatList(status.unread.map(oneLine)));
    console.log(kleur.bold("In flight:"));
    console.log(formatList(status.in_flight.map((message) => `#${message.id} claimed_by=${message.claimed_by ?? "-"} ${describeClaim(message, status.server_now)}${workSuffix(message.work_preview)}`)));
    console.log(kleur.bold("Delivered recent:"));
    console.log(formatList(status.delivered_recent.map((message) => `#${message.id} [${message.status}] ${message.from_agent}: ${previewText(message.content, maxPreview)}${workSuffix(message.work_preview)}`)));
  });

program
  .command("inbox-previews")
  .description("Preview unread inbox messages without consuming them or printing full bodies")
  .requiredOption("--agent <name>", "agent inbox to inspect")
  .option("--project <name>", "accepted for consistency; inbox ownership is still by agent")
  .option("--area <name>", "accepted for consistency; inbox ownership is still by agent")
  .option("--team <name>", "only inspect messages for this team (use 'all' for every team)")
  .option("--thread <id>", "only preview messages in this thread")
  .option("--since-id <id>", "only preview messages with id > this")
  .option("-n, --last <count>", "maximum previews", "20")
  .option("--wait-s <seconds>", "block up to N seconds for a message")
  .option("--preview-chars <count>", "max content preview chars per message", "300")
  .option("--json", "print raw JSON")
  .action(async (opts: { agent: string; project?: string; area?: string; team?: string; thread?: string; sinceId?: string; last: string; waitS?: string; previewChars: string; json?: boolean }) => {
    const scope = resolveScopeOptions(opts.project, opts.area, opts.team);
    const previews = await inboxPreviews({
      agent: opts.agent,
      ...scope,
      thread_id: opts.thread,
      since_id: opts.sinceId ? Number(opts.sinceId) : undefined,
      limit: Number(opts.last),
      wait_s: opts.waitS ? Number(opts.waitS) : undefined,
      preview_chars: Number(opts.previewChars),
    });
    if (opts.json === true) {
      console.log(JSON.stringify(previews, null, 2));
      return;
    }
    console.log(formatList(previews.map((message) => `#${message.id} ${message.from_agent} ${message.kind} len=${message.content_length}${message.truncated ? " truncated" : ""}: ${message.content_preview}${workSuffix(message.work_preview)}`)));
  });

program
  .command("tasks")
  .description("List tasks or watch task changes")
  .option("--state <state>", "filter by task state")
  .option("--all", "include terminal tasks (completed, failed, canceled)")
  .option("--watch", "keep running and print new/changed tasks")
  .option("--interval <ms>", "watch poll interval in ms", "1000")
  .option("--project <name>", "project scope (default current repo; use 'all' for global)")
  .option("--area <name>", "area scope from .agent-bus.json (use 'all' for every area)")
  .option("--required-capability <name>", "filter by required task capability")
  .option("--team <name>", "team scope (use 'all' for every team)")
  .option("--mode <mode>", "filter by task mode")
  .option("--milestone <label>", "filter by milestone label")
  .option("--manager-reviewed", "only reviewed tasks")
  .action(async (opts: { state?: string; all?: boolean; watch?: boolean; interval: string; project?: string; area?: string; team?: string; requiredCapability?: string; mode?: string; milestone?: string; managerReviewed?: boolean }) => {
    await tasks({
      state: opts.state,
      all: opts.all,
      watch: opts.watch,
      intervalMs: Number(opts.interval),
      requiredCapability: opts.requiredCapability,
      mode: opts.mode,
      milestone: opts.milestone,
      managerReviewed: opts.managerReviewed,
      ...resolveScopeOptions(opts.project, opts.area, opts.team),
    });
  });

program
  .command("kanban")
  .description("Show tasks grouped as a Kanban board")
  .option("--all", "include completed, failed, and canceled columns")
  .option("--done", "show only completed, failed, and canceled columns")
  .option("--compact", "print shorter task rows")
  .option("--state-columns", "show raw task state columns instead of workflow lanes")
  .option("--watch", "keep refreshing the board")
  .option("--interval <ms>", "watch refresh interval in ms", "2000")
  .option("-n, --last <count>", "maximum tasks to load", "200")
  .option("--project <name>", "project scope (default current repo; use 'all' for global)")
  .option("--area <name>", "area scope from .agent-bus.json (use 'all' for every area)")
  .option("--team <name>", "team scope (use 'all' for every team)")
  .option("--milestone <label>", "filter by milestone label")
  .action(async (opts: { all?: boolean; done?: boolean; compact?: boolean; stateColumns?: boolean; watch?: boolean; interval: string; last: string; project?: string; area?: string; team?: string; milestone?: string }) => {
    await kanban({
      all: opts.all,
      done: opts.done,
      compact: opts.compact,
      stateColumns: opts.stateColumns,
      watch: opts.watch,
      intervalMs: Number(opts.interval),
      limit: Number(opts.last),
      milestone: opts.milestone,
      ...resolveScopeOptions(opts.project, opts.area, opts.team),
    });
  });

program
  .command("done")
  .description("List completed, failed, or canceled tasks")
  .option("--state <state>", "completed, failed, or canceled")
  .option("-n, --last <count>", "maximum tasks to show", "100")
  .option("--project <name>", "project scope (default current repo; use 'all' for global)")
  .option("--area <name>", "area scope from .agent-bus.json (use 'all' for every area)")
  .option("--team <name>", "team scope (use 'all' for every team)")
  .option("--milestone <label>", "filter by milestone label")
  .action((opts: { state?: string; last: string; project?: string; area?: string; team?: string; milestone?: string }) => {
    doneTasks({
      state: opts.state,
      limit: Number(opts.last),
      milestone: opts.milestone,
      ...resolveScopeOptions(opts.project, opts.area, opts.team),
    });
  });

program
  .command("backlog")
  .description("List parked backlog ideas plus ready open work")
  .option("--ready", "show only open/ready work")
  .option("--ideas", "show only backlog/idea work")
  .option("-n, --last <count>", "maximum tasks to show", "100")
  .option("--project <name>", "project scope (default current repo; use 'all' for global)")
  .option("--area <name>", "area scope from .agent-bus.json (use 'all' for every area)")
  .option("--team <name>", "team scope (use 'all' for every team)")
  .option("--milestone <label>", "filter by milestone label")
  .action((opts: { ready?: boolean; ideas?: boolean; last: string; project?: string; area?: string; team?: string; milestone?: string }) => {
    const state: TaskState | TaskState[] = opts.ready === true ? "open" : opts.ideas === true ? "backlog" : ["backlog", "open"];
    const rows = listTasks({
      ...resolveScopeOptions(opts.project, opts.area, opts.team),
      state,
      milestone: opts.milestone,
      include_terminal: false,
      limit: Number(opts.last),
    });
    const banner = scopeBanner(resolveScopeOptions(opts.project, opts.area, opts.team));
    if (banner) console.log(banner);
    console.log(kleur.bold("Backlog"));
    console.log(formatList(rows.map((task) => `#${task.id} p${task.priority} [${task.state}] ${task.title}${task.milestone ? ` milestone=${task.milestone}` : ""}${task.claimed_by ? ` held=${task.claimed_by}` : ""}`)));
  });

program
  .command("idea <title>")
  .description("Capture an idea as a backlog task")
  .requiredOption("--by <agent>", "agent/user creating the idea")
  .option("--description <text>", "optional description")
  .option("--priority <n>", "numeric priority", "0")
  .option("--milestone <label>", "optional milestone label")
  .option("--project <name>", "project scope (default current repo; use all for global)")
  .option("--area <name>", "area scope (use all for global)")
  .option("--team <name>", "team scope")
  .action((title: string, opts: { by: string; description?: string; priority: string; milestone?: string; project?: string; area?: string; team?: string }) => {
    const scope = resolveScopeOptions(opts.project, opts.area, opts.team);
    const task = createTask({
      requested_by: opts.by,
      title,
      description: opts.description,
      state: "backlog",
      priority: Number(opts.priority),
      milestone: opts.milestone ?? null,
      project: scope.project === PROJECT_WILDCARD ? null : (scope.project ?? null),
      area: scope.area === AREA_WILDCARD ? null : (scope.area ?? null),
      team: scope.team === TEAM_WILDCARD ? null : (scope.team ?? null),
      mode: "investigate_only",
    });
    console.log(`${kleur.green("idea")} task #${task.id} captured in backlog`);
  });

program
  .command("task-park <task-id>")
  .description("Move an open task back to backlog")
  .requiredOption("--by <agent>", "requester/holder moving the task")
  .option("--reason <text>", "optional event note")
  .action((taskId: string, opts: { by: string; reason?: string }) => {
    const task = updateTask({ agent: opts.by, task_id: Number(taskId), state: "backlog" });
    if (opts.reason) {
      recordTaskEvent({ by_agent: opts.by, task_id: task.id, event_type: "note", message: opts.reason, phase: "backlog" });
    }
    console.log(`${kleur.yellow("parked")} task #${task.id} in backlog`);
  });

program
  .command("task-promote <task-id>")
  .description("Promote a backlog task to open/ready work")
  .requiredOption("--by <agent>", "requester promoting the task")
  .option("--priority <n>", "new numeric priority")
  .option("--milestone <label>", "set/update milestone label")
  .option("--note <text>", "optional event note")
  .action((taskId: string, opts: { by: string; priority?: string; milestone?: string; note?: string }) => {
    const task = updateTask({
      agent: opts.by,
      task_id: Number(taskId),
      state: "open",
      priority: opts.priority ? Number(opts.priority) : undefined,
      milestone: opts.milestone,
    });
    recordTaskEvent({
      by_agent: opts.by,
      task_id: task.id,
      event_type: "progress",
      message: opts.note ?? "promoted from backlog",
      phase: "ready",
    });
    console.log(`${kleur.green("promoted")} task #${task.id} to open`);
  });

program
  .command("task-priority <task-id> <priority>")
  .description("Set task priority without changing ownership/state")
  .requiredOption("--by <agent>", "agent/user changing priority")
  .option("--note <text>", "optional reason")
  .action((taskId: string, priority: string, opts: { by: string; note?: string }) => {
    const task = updateTask({ agent: opts.by, task_id: Number(taskId), priority: Number(priority) });
    if (opts.note) {
      recordTaskEvent({ by_agent: opts.by, task_id: task.id, event_type: "note", message: `priority -> ${task.priority}: ${opts.note}` });
    }
    console.log(`${kleur.green("priority")} task #${task.id} p${task.priority}`);
  });

program
  .command("inject")
  .description("Send a message into the bus from the human relay")
  .requiredOption("--to <agent>", "recipient agent")
  .option("--from <agent>", "sender name (default 'human')", "human")
  .argument("<message>", "the message body")
  .action((message: string, opts: { from: string; to: string }) => {
    register({ name: opts.from, capabilities: ["human"], replace: true });
    const m = send({ from: opts.from, to: opts.to, content: message });
    console.log(formatMessage(m));
  });

program
  .command("send")
  .description("Send a direct message to one agent")
  .requiredOption("--to <agent>", "recipient agent")
  .option("--from <agent>", "sender name", "human")
  .option("--message <text>", "message body")
  .option("--work-file <path>", "optional sender-reported work JSON for this direct message")
  .option("--thread <id>", "existing thread id")
  .option("--priority <priority>", "low, normal, high, or urgent")
  .option("--project <name>", "sender project scope (default current repo; use all for global)")
  .option("--area <name>", "sender area scope (use all for global)")
  .option("--team <name>", "sender team scope")
  .argument("[message]", "message body")
  .action((messageArg: string | undefined, opts: {
    to: string;
    from: string;
    message?: string;
    workFile?: string;
    thread?: string;
    priority?: string;
    project?: string;
    area?: string;
    team?: string;
  }) => {
    const message = opts.message ?? messageArg;
    if (message === undefined) {
      throw new Error("send requires a message body via --message or positional argument");
    }
    const work = opts.workFile === undefined ? undefined : messageWorkSchema.parse(JSON.parse(readFileSync(opts.workFile, "utf8")));
    // A direct message without explicit scope goes to the recipient's own project/team, so it reaches
    // a listener scoped there; the current folder only decides when the recipient has no scope.
    const explicit = [opts.project, opts.area, opts.team].some(value => value !== undefined);
    const recipient = whois().find(agent => agent.name === opts.to);
    const scope = !explicit && recipient && (recipient.project || recipient.team)
      ? { project: recipient.project ?? undefined, area: recipient.area ?? undefined, team: recipient.team ?? undefined }
      : resolveScopeOptions(opts.project, opts.area, opts.team);
    register({
      name: opts.from,
      capabilities: ["cli"],
      replace: true,
      project: scope.project === PROJECT_WILDCARD ? null : (scope.project ?? null),
      area: scope.area === AREA_WILDCARD ? null : (scope.area ?? null),
      team: scope.team === TEAM_WILDCARD ? null : (scope.team ?? null),
    });
    const sent = send({
      from: opts.from,
      to: opts.to,
      content: message,
      ...(work ? { work } : {}),
      thread_id: opts.thread,
      priority: opts.priority as MessagePriority | undefined,
    });
    console.log(formatMessage(sent));
    // Say so when the message's scope differs from where the recipient listens, instead of letting it wait unseen.
    const mismatch = recipient && (["project", "team"] as const).filter(key => recipient[key] && recipient[key] !== sent[key]);
    if (recipient && mismatch && mismatch.length) {
      console.error(kleur.yellow(`warning: ${opts.to} is in project ${recipient.project ?? "-"}, team ${recipient.team ?? "-"}; this message is in project ${sent.project ?? "-"}, team ${sent.team ?? "-"}. ` +
        `A listener scoped to its own project/team will not receive it. Re-send with --project ${recipient.project ?? "<name>"}${recipient.team ? ` --team ${recipient.team}` : ""}.`));
    }
  });

program
  .command("send-team")
  .description("Send one message to every active agent in a team")
  .requiredOption("--from <agent>", "sender agent")
  .requiredOption("--team <team>", "team name")
  .option("--project <name>", "project scope (use all for global)")
  .option("--area <name>", "area scope (use all for global)")
  .option("--thread <id>", "existing thread id")
  .option("--include-self", "also send to the sender")
  .argument("<message>", "message body")
  .action((message: string, opts: { from: string; team: string; project?: string; area?: string; thread?: string; includeSelf?: boolean }) => {
    const sent = sendTeam({
      from: opts.from,
      team: opts.team,
      content: message,
      thread_id: opts.thread,
      include_self: opts.includeSelf,
      ...resolveScopeOptions(opts.project, opts.area),
    });
    console.log(`${kleur.green("sent")} ${sent.length} team message(s)`);
    for (const row of sent) console.log(formatMessage(row));
  });

program
  .command("ask-async")
  .description("Create an ask and return immediately instead of blocking for the reply")
  .requiredOption("--from <agent>", "sender agent")
  .requiredOption("--to <agent>", "recipient agent")
  .option("--thread <id>", "existing thread id")
  .argument("<question>", "question body")
  .action((question: string, opts: { from: string; to: string; thread?: string }) => {
    const result = askAsync({
      from: opts.from,
      to: opts.to,
      question,
      thread_id: opts.thread,
    });
    console.log(formatMessage(result.ask));
    console.log(kleur.bold("Next:"));
    console.log(formatList(result.suggested_next_actions));
  });

program
  .command("ask-team")
  .description("Ask the best active member of a team")
  .requiredOption("--from <agent>", "sender agent")
  .requiredOption("--team <team>", "team name")
  .option("--capability <name>", "required capability")
  .option("--role <role>", "required role")
  .option("--timeout <seconds>", "seconds to wait", "60")
  .option("--project <name>", "project scope (use all for global)")
  .option("--area <name>", "area scope (use all for global)")
  .argument("<question>", "question body")
  .action(async (question: string, opts: { from: string; team: string; capability?: string; role?: string; timeout: string; project?: string; area?: string }) => {
    const answer = await askTeam({
      from: opts.from,
      team: opts.team,
      question,
      capability: opts.capability,
      role: opts.role,
      timeout_s: Number(opts.timeout),
      ...resolveScopeOptions(opts.project, opts.area),
    });
    console.log(formatMessage(answer));
  });

program
  .command("delegate")
  .description("Create a task, assign it, notify the assignee, and require acknowledgement by default")
  .requiredOption("--from <agent>", "coordinator/requester agent")
  .requiredOption("--to <agent>", "assignee agent")
  .requiredOption("--title <text>", "task title")
  .option("--description <text>", "task description")
  .option("--request <text>", "brief: the user's exact words")
  .option("--goal <text>", "brief: the result the user wants and why")
  .option("--done-when <text>", "brief: a result someone can check (repeat for more)", collect)
  .option("--limits <text>", "brief: what must not change (repeat for more)", collect)
  .option("--known <text>", "brief: useful facts, files or past attempts (repeat for more)", collect)
  .option("--unsure <text>", "brief: your guesses and open points (repeat for more)", collect)
  .option("--small", "brief: tiny clear job, no need to confirm understanding")
  .option("--mode <mode>", "investigate_only, propose_patch, edit_files, or test_only")
  .option("--expect <text>", "expected output")
  .option("--priority <n>", "task priority", "0")
  .option("--scope <list>", "comma-separated file scope")
  .option("--edit-scope <list>", "comma-separated edit scope")
  .option("--read-scope <list>", "comma-separated read scope")
  .option("--capability <name>", "required capability")
  .option("--deadline <ms>", "deadline as ms epoch")
  .option("--checkin <ms>", "check-in time as ms epoch")
  .option("--cwd <path>", "working directory")
  .option("--thread <id>", "existing thread id")
  .option("--no-ack", "do not require acknowledgement")
  .option("--review", "require approved review before completion")
  .option("--independent-review", "reject task holder/pending assignee as reviewer")
  .option("--allow-pending-agent", "reserve for an agent that is not registered yet")
  .option("--allow-conflicts", "allow overlapping edit scopes")
  .option("--project <name>", "project scope (use all for global)")
  .option("--area <name>", "area scope (use all for global)")
  .option("--team <name>", "team scope")
  .action((opts: {
    from: string;
    to: string;
    title: string;
    description?: string;
    request?: string;
    goal?: string;
    doneWhen?: string[];
    limits?: string[];
    known?: string[];
    unsure?: string[];
    small?: boolean;
    mode?: string;
    expect?: string;
    priority: string;
    scope?: string;
    editScope?: string;
    readScope?: string;
    capability?: string;
    deadline?: string;
    checkin?: string;
    cwd?: string;
    thread?: string;
    ack?: boolean;
    review?: boolean;
    independentReview?: boolean;
    allowPendingAgent?: boolean;
    allowConflicts?: boolean;
    project?: string;
    area?: string;
    team?: string;
  }) => {
    const scope = resolveScopeOptions(opts.project, opts.area);
    const result = delegate({
      from: opts.from,
      to_agent: opts.to,
      title: opts.title,
      description: opts.description,
      brief: briefFromOptions(opts),
      mode: opts.mode as never,
      expected_output: opts.expect ?? null,
      priority: Number(opts.priority),
      file_scope: opts.scope ? splitList(opts.scope) : undefined,
      edit_scope: opts.editScope ? splitList(opts.editScope) : undefined,
      read_scope: opts.readScope ? splitList(opts.readScope) : undefined,
      required_capability: opts.capability ?? null,
      deadline_at: opts.deadline ? Number(opts.deadline) : null,
      checkin_at: opts.checkin ? Number(opts.checkin) : null,
      cwd: opts.cwd,
      thread_id: opts.thread,
      ack_required: opts.ack !== false,
      review_required: opts.review === true,
      independent_review: opts.independentReview === true,
      allow_pending_agent: opts.allowPendingAgent,
      allow_conflicts: opts.allowConflicts,
      project: scope.project === PROJECT_WILDCARD ? null : (scope.project ?? undefined),
      area: scope.area === AREA_WILDCARD ? null : (scope.area ?? undefined),
      team: opts.team ?? undefined,
    });
    console.log(`${kleur.green("delegated")} task #${result.task.id} to ${opts.to}`);
    console.log(`state=${result.task.state} pending=${result.pending ? "yes" : "no"} thread=${result.task.thread_id}`);
    console.log(kleur.bold("Next:"));
    console.log(formatList(result.suggested_next_actions));
  });

program
  .command("delegate-team")
  .description("Create tracked tasks for active members of a team and show skipped recipients")
  .requiredOption("--from <agent>", "coordinator/requester agent")
  .requiredOption("--team <name>", "team to delegate to")
  .requiredOption("--title <text>", "task title")
  .option("--description <text>", "task description")
  .option("--request <text>", "brief: the user's exact words")
  .option("--goal <text>", "brief: the result the user wants and why")
  .option("--done-when <text>", "brief: a result someone can check (repeat for more)", collect)
  .option("--limits <text>", "brief: what must not change (repeat for more)", collect)
  .option("--known <text>", "brief: useful facts, files or past attempts (repeat for more)", collect)
  .option("--unsure <text>", "brief: your guesses and open points (repeat for more)", collect)
  .option("--small", "brief: tiny clear job, no need to confirm understanding")
  .option("--mode <mode>", "investigate_only, propose_patch, edit_files, or test_only")
  .option("--expect <text>", "expected output")
  .option("--priority <n>", "task priority", "0")
  .option("--scope <list>", "comma-separated file scope")
  .option("--edit-scope <list>", "comma-separated edit scope")
  .option("--read-scope <list>", "comma-separated read scope")
  .option("--capability <name>", "only delegate to active team members with this capability")
  .option("--required-capability <name>", "capability required to claim each created task")
  .option("--role <name>", "only delegate to active team members with this role")
  .option("--deadline <ms>", "deadline as ms epoch")
  .option("--checkin <ms>", "check-in time as ms epoch")
  .option("--cwd <path>", "working directory")
  .option("--thread <id>", "existing thread id to share across all tasks")
  .option("--max <n>", "maximum tasks to create", "50")
  .option("--include-self", "include sender if they are in the target team")
  .option("--no-ack", "do not require acknowledgement")
  .option("--review", "require approved review before completion")
  .option("--independent-review", "reject task holder/pending assignee as reviewer")
  .option("--allow-conflicts", "allow overlapping edit scopes")
  .option("--project <name>", "project scope (use all for global)")
  .option("--area <name>", "area scope (use all for global)")
  .action((opts: {
    from: string;
    team: string;
    title: string;
    description?: string;
    request?: string;
    goal?: string;
    doneWhen?: string[];
    limits?: string[];
    known?: string[];
    unsure?: string[];
    small?: boolean;
    mode?: string;
    expect?: string;
    priority: string;
    scope?: string;
    editScope?: string;
    readScope?: string;
    capability?: string;
    requiredCapability?: string;
    role?: string;
    deadline?: string;
    checkin?: string;
    cwd?: string;
    thread?: string;
    max: string;
    includeSelf?: boolean;
    ack?: boolean;
    review?: boolean;
    independentReview?: boolean;
    allowConflicts?: boolean;
    project?: string;
    area?: string;
  }) => {
    const scope = resolveScopeOptions(opts.project, opts.area);
    const result = delegateTeam({
      from: opts.from,
      team: opts.team,
      title: opts.title,
      description: opts.description,
      brief: briefFromOptions(opts),
      mode: opts.mode as never,
      expected_output: opts.expect ?? null,
      priority: Number(opts.priority),
      file_scope: opts.scope ? splitList(opts.scope) : undefined,
      edit_scope: opts.editScope ? splitList(opts.editScope) : undefined,
      read_scope: opts.readScope ? splitList(opts.readScope) : undefined,
      capability: opts.capability,
      required_capability: opts.requiredCapability ?? null,
      role: opts.role as never,
      deadline_at: opts.deadline ? Number(opts.deadline) : null,
      checkin_at: opts.checkin ? Number(opts.checkin) : null,
      cwd: opts.cwd,
      thread_id: opts.thread,
      max_recipients: Number(opts.max),
      include_self: opts.includeSelf === true,
      ack_required: opts.ack !== false,
      review_required: opts.review === true,
      independent_review: opts.independentReview === true,
      allow_conflicts: opts.allowConflicts,
      project: scope.project === PROJECT_WILDCARD ? null : (scope.project ?? undefined),
      area: scope.area === AREA_WILDCARD ? null : (scope.area ?? undefined),
    });
    console.log(`${kleur.green("delegated")} ${result.delegated_count}/${result.expected_count} tracked task(s) to team ${result.team}`);
    console.log(`thread=${result.thread_id}`);
    console.log(kleur.bold("Tasks:"));
    console.log(formatList(result.tasks.map((entry) => `#${entry.task.id} ${entry.task.claimed_by ?? entry.task.pending_assignee ?? "-"} ${entry.task.title}`)));
    if (result.skipped.length > 0) {
      console.log(kleur.bold("Skipped:"));
      console.log(formatList(result.skipped.map((entry) => `${entry.agent} ${entry.reason} ${entry.presence}/${entry.age_s}s`)));
    }
    console.log(kleur.bold("Next:"));
    console.log(formatList(result.suggested_next_actions));
  });

program
  .command("pause <agent>")
  .description("Stop delivering messages to this agent (they queue up)")
  .action((agent: string) => {
    setPaused(agent, true);
    console.log(kleur.yellow(`paused ${agent}`));
  });

program
  .command("sleep <agent>")
  .description("Mark an agent as sleeping")
  .action((agent: string) => {
    sleepAgent(agent);
    console.log(kleur.yellow(`sleeping ${agent}`));
  });

program
  .command("wake <agent>")
  .description("Wake a sleeping agent")
  .action((agent: string) => {
    wakeAgent(agent);
    console.log(kleur.green(`awake ${agent}`));
  });

program
  .command("status <agent> <status>")
  .description("Set agent status: idle, working, blocked, waiting_review, sleeping")
  .action((agent: string, status: string) => {
    setAgentStatus(agent, status as never);
    console.log(kleur.green(`${agent} status=${status}`));
  });

program
  .command("ack-task <task-id>")
  .description("Acknowledge an assigned task as claimed, declined, or blocked")
  .requiredOption("--agent <name>", "agent acknowledging the task")
  .requiredOption("--response <value>", "claimed, declined, or blocked")
  .option("--note <text>", "optional acknowledgement note, or your question with --response blocked")
  .option("--understanding <text>", "what the user wants and what you will do")
  .action((taskId: string, opts: { agent: string; response: string; note?: string; understanding?: string }) => {
    const task = acknowledgeTask({
      agent: opts.agent,
      task_id: Number(taskId),
      response: opts.response as never,
      note: opts.note,
      understanding: opts.understanding,
    });
    console.log(`${kleur.green("acknowledged")} task #${task.id} ${task.acknowledged_by ?? ""}`);
  });

program
  .command("review-task <task-id>")
  .description("Submit verifier review for a task")
  .requiredOption("--reviewer <name>", "reviewing agent")
  .option("--approve", "mark review approved")
  .option("--changes-requested", "mark review as changes requested")
  .option("--notes <text>", "review notes")
  .option("--solves <answer>", "does it give the user what they asked for: yes, partly or no")
  .action((taskId: string, opts: { reviewer: string; approve?: boolean; changesRequested?: boolean; notes?: string; solves?: string }) => {
    if (opts.approve !== true && opts.changesRequested !== true) {
      throw new Error("pass --approve or --changes-requested");
    }
    const task = submitReview({
      reviewer: opts.reviewer,
      task_id: Number(taskId),
      approved: opts.approve === true,
      notes: opts.notes,
      solves_request: opts.solves as never,
    });
    console.log(`${kleur.green("reviewed")} task #${task.id} ${task.review_state}`);
  });

program
  .command("task-event <task-id>")
  .description("Record or list task progress/event rows")
  .option("--by <agent>", "agent recording the event")
  .option("--type <type>", "note, phase, progress, log, result, or cancel", "note")
  .option("--message <text>", "event message")
  .option("--phase <phase>", "optional phase; also updates task.phase")
  .option("--metadata <json>", "optional JSON metadata object")
  .option("--list", "list events instead of recording")
  .option("-n, --last <count>", "how many events to list", "50")
  .option("--project <name>", "project scope (use all for global)")
  .option("--area <name>", "area scope (use all for global)")
  .action((taskId: string, opts: { by?: string; type: string; message?: string; phase?: string; metadata?: string; list?: boolean; last: string; project?: string; area?: string }) => {
    if (opts.list === true) {
      const rows = listTaskEvents({
        ...resolveScopeOptions(opts.project, opts.area),
        task_id: Number(taskId),
        limit: Number(opts.last),
      });
      console.log(formatList(rows.map((row) => `#${row.id} [${row.event_type}] ${row.by_agent}: ${row.message}${row.phase ? ` phase=${row.phase}` : ""}`)));
      return;
    }
    if (!opts.by || !opts.message) throw new Error("--by and --message are required unless --list is used");
    const metadata = opts.metadata ? parseJsonObject(opts.metadata, "--metadata") : undefined;
    const row = recordTaskEvent({
      by_agent: opts.by,
      task_id: Number(taskId),
      event_type: opts.type as never,
      message: opts.message,
      phase: opts.phase ?? null,
      metadata,
    });
    console.log(`${kleur.green("recorded")} task event #${row.id}`);
  });

program
  .command("task-start <task-id>")
  .description("Move a claimed/blocked task into Doing with a phase note")
  .requiredOption("--by <agent>", "agent moving the task")
  .option("--phase <phase>", "phase to set", "working")
  .option("--message <text>", "event message")
  .action((taskId: string, opts: { by: string; phase: string; message?: string }) => {
    moveTaskPhase(Number(taskId), opts.by, opts.phase, opts.message ?? "started work");
  });

program
  .command("task-phase <task-id> <phase>")
  .description("Set task phase and record a phase event")
  .requiredOption("--by <agent>", "agent moving the task")
  .option("--message <text>", "event message")
  .action((taskId: string, phase: string, opts: { by: string; message?: string }) => {
    moveTaskPhase(Number(taskId), opts.by, phase, opts.message);
  });

program
  .command("task-testing <task-id>")
  .description("Move a task into the Testing Kanban lane")
  .requiredOption("--by <agent>", "agent moving the task")
  .option("--message <text>", "event message", "testing started")
  .action((taskId: string, opts: { by: string; message: string }) => {
    moveTaskPhase(Number(taskId), opts.by, "testing", opts.message);
  });

program
  .command("task-done <task-id>")
  .description("Complete a task and record final result evidence")
  .requiredOption("--by <agent>", "agent completing the task")
  .requiredOption("--result <text>", "final answer or result summary")
  .option("--proof <item: text>", "proof for a done_when item, like \"1: npm test passed\" (repeat for more)", parseProof)
  .action((taskId: string, opts: { by: string; result: string; proof?: DoneCheckInput }) => {
    completeTask(Number(taskId), opts.by, opts.result, opts.proof);
  });

program
  .command("task <task-id>")
  .description("Show readable task details, evidence, and thread messages")
  .option("-n, --last <count>", "maximum related rows per section", "50")
  .option("--json", "print raw JSON")
  .action((taskId: string, opts: { last: string; json?: boolean }) => {
    taskDetail(Number(taskId), Number(opts.last), opts.json === true);
  });

program
  .command("task-result <task-id>")
  .description("Show a task with event log, tests, memories, and thread messages")
  .option("-n, --last <count>", "maximum related rows per section", "50")
  .option("--json", "print raw JSON")
  .action((taskId: string, opts: { last: string; json?: boolean }) => {
    const result = taskResult(Number(taskId), Number(opts.last));
    if (opts.json === true) {
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    console.log(kleur.bold(`#${result.task.id} ${result.task.title}`));
    console.log(`state=${result.task.state} phase=${result.task.phase ?? "-"} holder=${result.task.claimed_by ?? "-"}`);
    if (result.pending_owner_questions.length) {
      console.log(kleur.bold("Blocking owner questions:"));
      for (const lookup of result.pending_owner_questions) console.log("question_get " + JSON.stringify(lookup));
      if (result.has_more_owner_questions) console.log("More blocking questions exist; increase --last.");
    }
    if (result.owner_question_gate.risks.some(r => r.question_id === null)) console.log("A dependency in this task's previous scope needs owner reconciliation.");
    console.log(kleur.bold("Events:"));
    console.log(formatList(result.events.map((row) => `#${row.id} [${row.event_type}] ${row.by_agent}: ${row.message}${row.phase ? ` phase=${row.phase}` : ""}`)));
    console.log(kleur.bold("Test evidence:"));
    console.log(formatList(result.test_results.map((row) => `#${row.id} [${row.status}] ${row.command}${row.output_summary ? ` - ${row.output_summary}` : ""}`)));
    console.log(kleur.bold("Memories:"));
    console.log(formatList(result.memories.map((row) => `#${row.id} [${row.kind}] ${row.content}`)));
    console.log(kleur.bold("Messages:"));
    console.log(formatList(result.messages.map((row) => `#${row.id} ${row.from_agent} -> ${row.to_agent}: ${row.content}`)));
  });

program
  .command("wait-task <task-id>")
  .description("Wait for a task update/event/message/test result and print latest status")
  .option("--wait-s <seconds>", "seconds to wait, max 110", "110")
  .option("--since <ms>", "activity must be newer than this ms epoch")
  .option("-n, --last <count>", "maximum related rows per section", "50")
  .option("--json", "print raw JSON")
  .action(async (taskId: string, opts: { waitS: string; since?: string; last: string; json?: boolean }) => {
    const result = await waitForTask({
      task_id: Number(taskId),
      wait_s: Number(opts.waitS),
      since_updated_at: opts.since ? Number(opts.since) : undefined,
      limit: Number(opts.last),
    });
    if (opts.json === true) {
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    console.log(kleur.bold(`#${result.task.id} ${result.task.title}`));
    console.log(`state=${result.task.state} holder=${result.task.claimed_by ?? "-"} timed_out=${result.timed_out ? "yes" : "no"}`);
    console.log(`latest_event=${result.latest_event ? `#${result.latest_event.id} ${result.latest_event.message}` : "-"}`);
    console.log(`latest_message=${result.latest_message ? `#${result.latest_message.id} ${result.latest_message.from_agent}: ${result.latest_message.content}` : "-"}`);
    console.log(kleur.bold("Next:"));
    console.log(formatList(result.suggested_next_actions));
  });

program
  .command("message-status <message-id>")
  .description("Diagnose one message delivery/claim/reply state")
  .option("--json", "print raw JSON")
  .action((messageId: string, opts: { json?: boolean }) => {
    const result = messageStatus({ message_id: Number(messageId) });
    if (opts.json === true) {
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    console.log(formatMessage(result.message));
    console.log(kleur.bold("Diagnostics:"));
    console.log(formatList(result.diagnostics));
    console.log(kleur.bold("Next:"));
    console.log(formatList(result.suggested_next_actions));
  });

program
  .command("message <message-id>")
  .description("Fetch one message by id; use --preview-chars or --no-content for large messages")
  .option("--preview-chars <count>", "return only this many content chars")
  .option("--no-content", "return metadata and a small preview, not full content")
  .option("--include-content", "include full content (default; accepted for consistency)")
  .option("--project <name>", "require message project scope (use all for any project)")
  .option("--area <name>", "require message area scope (use all for any area)")
  .option("--team <name>", "require message team scope (use all for any team)")
  .option("--json", "print raw JSON")
  .action((messageId: string, opts: { previewChars?: string; content?: boolean; includeContent?: boolean; project?: string; area?: string; team?: string; json?: boolean }) => {
    const scoped = opts.project !== undefined || opts.area !== undefined || opts.team !== undefined
      ? resolveScopeOptions(opts.project, opts.area, opts.team)
      : {};
    const includeContent = opts.content === false ? false : true;
    const result = getMessage({
      message_id: Number(messageId),
      preview_chars: includeContent ? undefined : opts.previewChars ? Number(opts.previewChars) : undefined,
      include_content: includeContent,
      ...scoped,
    });
    if (opts.json === true) {
      console.log(JSON.stringify(opts.previewChars && "content" in result.message
        ? { ...result, message: withWorkPreview(result.message) } : result, null, 2));
      return;
    }
    const message = result.message;
    if ("content" in message) {
      console.log(formatMessage(message, { maxContentChars: opts.previewChars ? Number(opts.previewChars) : null, fullWork: !opts.previewChars }));
    } else {
      console.log(`#${message.id} ${message.from_agent} → ${message.to_agent} ${message.kind} [${message.status}] len=${message.content_length}${message.truncated ? " truncated" : ""}`);
      console.log(message.content_preview);
      if (message.work_preview) console.log(compactWork(message.work_preview));
    }
    console.log(kleur.bold("Next:"));
    console.log(formatList(result.suggested_next_actions));
  });

program
  .command("why-no-reply <message-id>")
  .description("Explain why a message or ask has no reply yet")
  .option("--json", "print raw JSON")
  .action((messageId: string, opts: { json?: boolean }) => {
    const result = whyNoReply(Number(messageId));
    if (opts.json === true) {
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    console.log(formatMessage(result.message));
    console.log(kleur.bold("Diagnostics:"));
    console.log(formatList(result.diagnostics));
    console.log(kleur.bold("Next:"));
    console.log(formatList(result.suggested_next_actions));
  });

program
  .command("reply-thread <thread-id>")
  .description("Send a message to the last other participant in a thread")
  .requiredOption("--from <agent>", "sender agent")
  .requiredOption("--message <text>", "message body")
  .action((threadId: string, opts: { from: string; message: string }) => {
    const message = replyThread({ from: opts.from, thread_id: threadId, message: opts.message });
    console.log(formatMessage(message));
  });

program
  .command("cancel-task <task-id>")
  .description("Cancel a non-terminal task and notify the other side")
  .requiredOption("--agent <name>", "requester or current holder")
  .option("--reason <text>", "why the task was canceled")
  .action((taskId: string, opts: { agent: string; reason?: string }) => {
    const result = cancelTask({
      agent: opts.agent,
      task_id: Number(taskId),
      reason: opts.reason ?? null,
    });
    console.log(`${kleur.yellow("canceled")} task #${result.task.id}${result.event ? ` event #${result.event.id}` : ""}`);
  });

program
  .command("handoff <task-id>")
  .description("Create a pinned handoff memory and optionally assign/release a task")
  .requiredOption("--from <agent>", "agent handing off")
  .requiredOption("--reason <text>", "handoff reason")
  .option("--to <agent>", "optional target agent")
  .option("--memory <text>", "memory content; defaults to the reason")
  .action((taskId: string, opts: { from: string; reason: string; to?: string; memory?: string }) => {
    const result = handoffTask({
      from_agent: opts.from,
      task_id: Number(taskId),
      to_agent: opts.to ?? null,
      reason: opts.reason,
      memory: opts.memory,
    });
    console.log(`${kleur.green("handoff")} task #${result.task.id}${result.memory ? ` memory #${result.memory.id}` : ""}`);
  });

program
  .command("scope-conflicts")
  .description("Check whether a proposed file scope overlaps active tasks")
  .requiredOption("--files <list>", "comma-separated file scope patterns")
  .option("--exclude-task <id>", "task id to ignore")
  .option("--project <name>", "project scope (use all for global)")
  .option("--area <name>", "area scope (use all for global)")
  .action((opts: { files: string; excludeTask?: string; project?: string; area?: string }) => {
    const conflicts = checkScopeConflicts({
      ...resolveScopeOptions(opts.project, opts.area),
      file_scope: opts.files.split(",").map((value) => value.trim()).filter(Boolean),
      exclude_task_id: opts.excludeTask ? Number(opts.excludeTask) : undefined,
    });
    if (conflicts.length === 0) {
      console.log(kleur.green("no scope conflicts"));
      return;
    }
    for (const conflict of conflicts) {
      console.log(`#${conflict.task_id} [${conflict.state}] ${conflict.title}${kleur.gray(` held=${conflict.claimed_by ?? "-"} overlap=${conflict.overlapping_scope}`)}`);
    }
  });

program
  .command("wait-for-agents")
  .description("Wait for an expected agent roster")
  .requiredOption("--names <list>", "comma-separated agent names")
  .option("--timeout <seconds>", "seconds to wait", "60")
  .option("--project <name>", "expected project scope (use all for any)")
  .option("--area <name>", "expected area scope (use all for any)")
  .action(async (opts: { names: string; timeout: string; project?: string; area?: string }) => {
    const result = await waitForAgents({
      ...resolveScopeOptions(opts.project, opts.area),
      names: opts.names.split(",").map((value) => value.trim()).filter(Boolean),
      timeout_s: Number(opts.timeout),
    });
    console.log(kleur.bold("Ready:"));
    console.log(formatList(result.ready.map((agent) => `${agent.name} ${agent.status}/${agent.presence}`)));
    console.log(kleur.bold("Missing:"));
    console.log(formatList(result.missing));
    console.log(kleur.bold("Stale:"));
    console.log(formatList(result.stale.map((agent) => `${agent.name} seen ${agent.age_s}s ago`)));
    console.log(kleur.bold("Wrong scope:"));
    console.log(formatList(result.wrong_scope.map((row) => `${row.name} is ${row.project ?? "-"}${row.area ? `/${row.area}` : ""}`)));
  });

program
  .command("decision")
  .description("Record or list project decisions")
  .option("--by <agent>", "agent recording the decision")
  .option("--decision <text>", "decision text")
  .option("--rationale <text>", "why this was decided")
  .option("--implemented", "mark decision implemented")
  .option("--source-file <path>", "source JSON: agent, external_quote or message; never secrets")
  .option("--supersedes <id>", "replace an active decision without deleting it", Number)
  .option("--task <id>", "linked task in exact scope", Number)
  .option("--goal <id>", "linked goal")
  .option("--repo <id>", "repository identity of linked goal")
  .option("--list", "list decisions")
  .option("--status <status>", "active (default), superseded or all")
  .option("--query <text>", "literal search in decision, rationale and source wording")
  .option("--id <id>", "read a specific decision; use --status all for history", Number)
  .option("--before <id>", "read older IDs", Number)
  .option("--source-preview <chars>", "source wording preview, default 240; max 16000", Number)
  .option("--json", "print structured data")
  .option("--project <name>", "project scope (use all for global)")
  .option("--area <name>", "area scope (use all for global)")
  .option("--team <name>", "team scope (use all for global)")
  .action((opts: { by?: string; decision?: string; rationale?: string; implemented?: boolean; list?: boolean; project?: string; area?: string; team?: string; sourceFile?: string; supersedes?: number; task?: number; goal?: string; repo?: string; status?: "active" | "superseded" | "all"; query?: string; id?: number; before?: number; sourcePreview?: number; json?: boolean }) => {
    const scope = resolveScopeOptions(opts.project, opts.area, opts.team);
    if (opts.list) {
      const rows = listDecisions({ ...scope, status: opts.status, query: opts.query, id: opts.id, before_id: opts.before, goal_id: opts.goal, task_id: opts.task, repo_id: opts.repo, source_preview_chars: opts.sourcePreview });
      if (opts.json) { console.log(JSON.stringify(rows, null, 2)); return; }
      for (const row of rows) {
        const mark = row.implemented ? "done" : "open";
        console.log(`#${row.id} [${row.status}; ${mark}] ${row.decision}${row.rationale ? kleur.gray(` - ${row.rationale}`) : ""}`);
        console.log(`  Source: ${row.source.verification}; author: ${row.source.author}${row.source.reference ? `; reference: ${row.source.reference}` : ""}`);
        if (row.source.text) console.log(`  Wording: ${row.source.text}${row.source.text_truncated ? " [truncated]" : ""}`);
        if (row.supersedes_id || row.superseded_by) console.log(`  Supersedes: ${row.supersedes_id ?? "none"}; replaced by: ${row.superseded_by ?? "none"}`);
      }
      return;
    }
    if (!opts.by || !opts.decision) throw new Error("--by and --decision are required unless --list is used");
    const row = recordDecision({
      by_agent: opts.by,
      decision: opts.decision,
      rationale: opts.rationale,
      implemented: opts.implemented,
      project: scope.project ?? null,
      area: scope.area ?? null,
      team: scope.team,
      source: opts.sourceFile ? decisionSourceSchema.parse(JSON.parse(readFileSync(opts.sourceFile, "utf8"))) : undefined,
      supersedes_id: opts.supersedes, task_id: opts.task, goal_id: opts.goal, repo_id: opts.repo,
    });
    console.log(opts.json ? JSON.stringify(row, null, 2) : `${kleur.green("recorded")} decision #${row.id} (${row.source.verification})`);
  });

program
  .command("remember <content>")
  .description("Record a durable project memory")
  .requiredOption("--by <agent>", "agent recording the memory")
  .option("--kind <kind>", "memory kind: summary, handoff, risk, todo, fact, blocker, lesson, gotcha, or custom", "summary")
  .option("--agent <name>", "optional subject/target agent")
  .option("--task <id>", "optional related task id")
  .option("--thread <id>", "optional related thread id")
  .option("--pinned", "pin the memory so brief surfaces it")
  .option("--supersedes <id>", "older memory id this one replaces")
  .option("--project <name>", "project scope (use all for global)")
  .option("--area <name>", "area scope (use all for global)")
  .action((content: string, opts: { by: string; kind: string; agent?: string; task?: string; thread?: string; pinned?: boolean; supersedes?: string; project?: string; area?: string }) => {
    const scope = resolveScopeOptions(opts.project, opts.area);
    const row = remember({
      by_agent: opts.by,
      kind: opts.kind,
      content,
      agent: opts.agent ?? null,
      task_id: opts.task ? Number(opts.task) : null,
      thread_id: opts.thread ?? null,
      pinned: opts.pinned,
      supersedes_id: opts.supersedes ? Number(opts.supersedes) : null,
      project: scope.project ?? null,
      area: scope.area ?? null,
    });
    console.log(`${kleur.green("remembered")} memory #${row.id}`);
  });

program
  .command("memories")
  .description("List durable project memories")
  .option("--agent <name>", "filter by author or subject agent")
  .option("--kind <kind>", "filter by memory kind")
  .option("--task <id>", "filter by related task id")
  .option("--thread <id>", "filter by related thread id")
  .option("--pinned", "only show pinned memories")
  .option("--unpinned", "only show unpinned memories")
  .option("--since <ms>", "only show memories created at or after this ms epoch")
  .option("-n, --last <count>", "how many to show", "50")
  .option("--project <name>", "project scope (use all for global)")
  .option("--area <name>", "area scope (use all for global)")
  .action((opts: { agent?: string; kind?: string; task?: string; thread?: string; pinned?: boolean; unpinned?: boolean; since?: string; last: string; project?: string; area?: string }) => {
    const pinned = opts.pinned ? true : opts.unpinned ? false : undefined;
    const rows = listMemories({
      ...resolveScopeOptions(opts.project, opts.area),
      agent: opts.agent,
      kind: opts.kind,
      task_id: opts.task ? Number(opts.task) : undefined,
      thread_id: opts.thread,
      pinned,
      since: opts.since ? Number(opts.since) : undefined,
      limit: Number(opts.last),
    });
    if (rows.length === 0) {
      console.log(kleur.gray("(no memories yet)"));
      return;
    }
    for (const row of rows) {
      const subject = row.agent ? ` agent=${row.agent}` : "";
      const task = row.task_id ? ` task=#${row.task_id}` : "";
      const thread = row.thread_id ? ` thread=${row.thread_id}` : "";
      const pinnedMark = row.pinned ? " pinned" : "";
      console.log(`#${row.id} [${row.kind}] ${row.content}${kleur.gray(pinnedMark + subject + task + thread)}`);
    }
  });

program
  .command("test-result")
  .description("Record or list test/build/lint evidence")
  .option("--by <agent>", "agent recording the result")
  .option("--task <id>", "related task id")
  .option("--command <text>", "command that was run")
  .option("--status <status>", "passed, failed, or skipped")
  .option("--summary <text>", "short output summary")
  .option("--git-ref <ref>", "git ref/commit/branch that was tested")
  .option("--cwd <path>", "working directory where the evidence was produced")
  .option("--list", "list results")
  .option("-n, --last <count>", "how many to list", "50")
  .option("--project <name>", "project scope (use all for global)")
  .option("--area <name>", "area scope (use all for global)")
  .action((opts: { by?: string; task?: string; command?: string; status?: string; summary?: string; gitRef?: string; cwd?: string; list?: boolean; last: string; project?: string; area?: string }) => {
    const scope = resolveScopeOptions(opts.project, opts.area);
    if (opts.list === true) {
      const rows = listTestResults({
        ...scope,
        task_id: opts.task ? Number(opts.task) : undefined,
        by_agent: opts.by,
        status: opts.status as never,
        limit: Number(opts.last),
      });
      console.log(formatList(rows.map((row) => `#${row.id} [${row.status}] ${row.command}${row.output_summary ? ` - ${row.output_summary}` : ""}${row.git_ref ? ` @${row.git_ref}` : ""}${row.cwd ? ` cwd=${row.cwd}` : ""}`)));
      return;
    }
    if (!opts.by || !opts.command || !opts.status) throw new Error("--by, --command, and --status are required unless --list is used");
    const row = recordTestResult({
      by_agent: opts.by,
      task_id: opts.task ? Number(opts.task) : null,
      command: opts.command,
      status: opts.status as never,
      output_summary: opts.summary ?? null,
      git_ref: opts.gitRef ?? null,
      cwd: opts.cwd ?? null,
      project: scope.project === PROJECT_WILDCARD ? null : (scope.project ?? null),
      area: scope.area === AREA_WILDCARD ? null : (scope.area ?? null),
    });
    console.log(`${kleur.green("recorded")} test result #${row.id}`);
  });

program
  .command("pin-memory <id>")
  .description("Pin a memory so brief surfaces it")
  .action((id: string) => {
    const row = pinMemory(Number(id), true);
    console.log(`${kleur.green("pinned")} memory #${row.id}`);
  });

program
  .command("unpin-memory <id>")
  .description("Unpin a memory")
  .action((id: string) => {
    const row = pinMemory(Number(id), false);
    console.log(`${kleur.green("unpinned")} memory #${row.id}`);
  });

program
  .command("brief")
  .description("Generate a startup/handoff brief from agents, tasks, decisions, memories, and messages")
  .option("--agent <name>", "filter memories for an agent")
  .option("-n, --last <count>", "maximum items per section", "10")
  .option("--project <name>", "project scope (use all for global)")
  .option("--area <name>", "area scope (use all for global)")
  .option("--team <name>", "team scope (use all for global)")
  .option("--recent-days <days>", "recency window for recent messages/memories/decisions; pinned memories never age out", "7")
  .action((opts: { agent?: string; last: string; project?: string; area?: string; team?: string; recentDays: string }) => {
    const brief = sessionBrief({
      ...resolveScopeOptions(opts.project, opts.area, opts.team),
      agent: opts.agent,
      limit: Number(opts.last),
      recent_window_ms: Number(opts.recentDays) * 24 * 60 * 60 * 1000,
    });
    console.log(kleur.bold("Active agents:"));
    console.log(formatList(brief.active_agents.map((agent) => `${agent.name} ${agent.status}/${agent.presence}`)));
    console.log(kleur.bold("Open tasks:"));
    console.log(formatList(brief.open_tasks.map((task) => `#${task.id} ${task.title}`)));
    console.log(kleur.bold("Blocked tasks:"));
    console.log(formatList(brief.blocked_tasks.map((task) => `#${task.id} ${task.title}${task.blocked_reason ? `: ${task.blocked_reason}` : ""}`)));
    console.log(kleur.bold("Stale tasks:"));
    console.log(formatList(brief.stale_tasks.map((task) => `#${task.id} ${task.title}`)));
    console.log(kleur.bold("Recent decisions:"));
    console.log(formatList(brief.recent_decisions.map((decision) => `#${decision.id} ${decision.decision}`)));
    console.log(kleur.bold("Pinned memories:"));
    console.log(formatList(brief.pinned_memories.map((memory) => `#${memory.id} [${memory.kind}] ${memory.content}`)));
    console.log(kleur.bold("Recent memories:"));
    console.log(formatList(brief.recent_memories.map((memory) => `#${memory.id} [${memory.kind}] ${memory.content}`)));
    console.log(kleur.bold("Recent messages:"));
    console.log(formatList(brief.recent_messages.map((message) => `#${message.id} ${message.from_agent} -> ${message.to_agent}: ${message.content}`)));
    console.log(kleur.bold("Suggested next actions:"));
    console.log(formatList(brief.suggested_next_actions));
  });

program
  .command("board")
  .description("Show the project manager board")
  .option("-n, --last <count>", "maximum items per section", "20")
  .option("--project <name>", "project scope (use all for global)")
  .option("--area <name>", "area scope (use all for global)")
  .option("--team <name>", "team scope")
  .action((opts: { last: string; project?: string; area?: string; team?: string }) => {
    const board = projectBoard({
      ...resolveScopeOptions(opts.project, opts.area),
      team: opts.team,
      limit: Number(opts.last),
    });
    console.log(kleur.bold("Agents:"));
    console.log(formatList(board.agents.map((agent) => `${agent.name} ${agent.status}/${agent.presence}`)));
    console.log(kleur.bold("Open tasks:"));
    console.log(formatList(board.open_tasks.map((task) => `#${task.id} ${task.title}`)));
    console.log(kleur.bold("Active tasks:"));
    console.log(formatList(board.active_tasks.map((task) => `#${task.id} ${task.title} held=${task.claimed_by ?? "-"}`)));
    console.log(kleur.bold("Blocked tasks:"));
    console.log(formatList(board.blocked_tasks.map((task) => `#${task.id} ${task.title}${task.blocked_reason ? `: ${task.blocked_reason}` : ""}`)));
    console.log(kleur.bold("Waiting review:"));
    console.log(formatList(board.waiting_review.map((task) => `#${task.id} ${task.title}`)));
    console.log(kleur.bold("Waiting acknowledgement:"));
    console.log(formatList(board.waiting_acknowledgement.map((task) => `#${task.id} ${task.title} assigned=${task.pending_assignee ?? task.claimed_by ?? "-"}`)));
    console.log(kleur.bold("Scope conflicts:"));
    console.log(formatList(board.scope_conflicts.map((row) => `#${row.task_id} ${row.title} overlaps #${row.conflicts[0]?.task_id}`)));
    console.log(kleur.bold("Pinned risks:"));
    console.log(formatList(board.pinned_risks.map((memory) => `#${memory.id} ${memory.content}`)));
    console.log(kleur.bold("Pinned handoffs:"));
    console.log(formatList(board.pinned_handoffs.map((memory) => `#${memory.id} ${memory.content}`)));
    console.log(kleur.bold("Suggested next actions:"));
    console.log(formatList(board.suggested_next_actions));
  });

program
  .command("team-board")
  .description("Show the manager board for one team")
  .requiredOption("--team <team>", "team name")
  .option("-n, --last <count>", "maximum items per section", "20")
  .option("--project <name>", "project scope (use all for global)")
  .option("--area <name>", "area scope (use all for global)")
  .action((opts: { team: string; last: string; project?: string; area?: string }) => {
    const board = teamBoard({
      ...resolveScopeOptions(opts.project, opts.area),
      team: opts.team,
      limit: Number(opts.last),
    });
    console.log(kleur.bold(`Team ${opts.team}`));
    console.log(kleur.bold("Agents:"));
    console.log(formatList(board.agents.map((agent) => `${agent.name} ${agent.status}/${agent.presence}`)));
    console.log(kleur.bold("Open tasks:"));
    console.log(formatList(board.open_tasks.map((task) => `#${task.id} ${task.title}`)));
    console.log(kleur.bold("Active tasks:"));
    console.log(formatList(board.active_tasks.map((task) => `#${task.id} ${task.title} held=${task.claimed_by ?? "-"}`)));
    console.log(kleur.bold("Suggested next actions:"));
    console.log(formatList(board.suggested_next_actions));
  });

program
  .command("final-report")
  .description("Generate a merge-readiness report from tasks")
  .option("--project <name>", "project scope (use all for global)")
  .option("--area <name>", "area scope (use all for global)")
  .option("--team <name>", "team scope (use all for global)")
  .action((opts: { project?: string; area?: string; team?: string }) => {
    const report = finalReport(resolveScopeOptions(opts.project, opts.area, opts.team));
    console.log(`Implemented:\n${formatList(report.implemented)}`);
    console.log(`Not implemented:\n${formatList(report.not_implemented)}`);
    console.log(`Known risks:\n${formatList(report.known_risks)}`);
    console.log(`Tests passed:\n${formatList(report.tests_passed)}`);
    console.log(`Test evidence:\n${formatList(report.test_results.map((row) => `#${row.id} [${row.status}] ${row.command}${row.output_summary ? ` - ${row.output_summary}` : ""}${row.git_ref ? ` @${row.git_ref}` : ""}${row.cwd ? ` cwd=${row.cwd}` : ""}`))}`);
    console.log(`Manual tests needed:\n${formatList(report.manual_tests_needed)}`);
    console.log(`Warnings:\n${formatList(report.warnings)}`);
    console.log(`Safe to commit: ${report.safe_to_commit ? "yes" : "no"}`);
    console.log(`Safe to push: ${report.safe_to_push ? "yes" : "no"}`);
    console.log("Safe to deploy: no unless user approves");
  });

program
  .command("review-gate")
  .description("Check whether the current project is ready to merge/push")
  .option("--project <name>", "project scope (use all for global)")
  .option("--area <name>", "area scope (use all for global)")
  .option("--team <name>", "team scope (use all for global)")
  .option("--json", "print raw JSON")
  .option("--hook-decision", "print a Claude Code Stop-hook decision JSON object")
  .action((opts: { project?: string; area?: string; team?: string; json?: boolean; hookDecision?: boolean }) => {
    const gate = reviewGate(resolveScopeOptions(opts.project, opts.area, opts.team));
    if (opts.hookDecision === true) {
      const reason = [...gate.blockers, ...gate.warnings].join("; ");
      console.log(JSON.stringify({ decision: gate.ok ? "approve" : "block", reason }, null, 2));
      return;
    }
    if (opts.json === true) {
      console.log(JSON.stringify(gate, null, 2));
      return;
    }
    console.log(`Ready: ${gate.ok ? kleur.green("yes") : kleur.red("no")}`);
    console.log(kleur.bold("Blockers:"));
    console.log(formatList(gate.blockers));
    console.log(kleur.bold("Warnings:"));
    console.log(formatList(gate.warnings));
    console.log(`Safe to commit: ${gate.final_report.safe_to_commit ? "yes" : "no"}`);
    console.log(`Safe to push: ${gate.final_report.safe_to_push ? "yes" : "no"}`);
  });

program
  .command("resume <agent>")
  .description("Resume delivery to this agent")
  .action((agent: string) => {
    setPaused(agent, false);
    console.log(kleur.green(`resumed ${agent}`));
  });

program
  .command("auto-wake-status <agent>")
  .description("Show existing-session notification state without reading the inbox")
  .action((agent: string) => { console.log(JSON.stringify(autoWakeStatus(agent))); });

program
  .command("register")
  .description("Join Local, optionally notifying this existing session")
  .option("--auto-wake-from <agent>", "Opt in to notifications from one trusted peer; may use model turns")
  .option("--session-replies", "Allow this Codex or Antigravity session to handle and reply to that peer via the receiver")
  .option("--wake-host <host>", "codex, claude (run in Monitor), or antigravity; default: detect host")
  .option("--conversation-id <uuid>", "Current Antigravity conversation when not supplied by host")
  .requiredOption("--name <name>")
  .option("--capabilities <list>", "comma-separated tags", "")
  .option("--role <role>", "agent role (pm, worker, verifier, reviewer, listener)")
  .option("--weight <n>", "routing weight for ask_best", "0")
  .option("--project <name>", "project scope")
  .option("--area <name>", "area scope")
  .option("--team <name>", "team scope")
  .option("--replace", "take over the name if already held")
  .action(async (opts: { name: string; capabilities: string; role?: string; weight: string; project?: string; area?: string; team?: string; replace?: boolean; autoWakeFrom?: string; wakeHost?: string; conversationId?: string; sessionReplies?: boolean }) => {
    if ((opts.wakeHost !== undefined || opts.conversationId !== undefined || opts.sessionReplies) && !opts.autoWakeFrom)
      throw new Error("Wake options require --auto-wake-from PEER");
    const caps = opts.capabilities
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const registration = {
      name: opts.name,
      capabilities: caps,
      replace: opts.replace,
      role: opts.role,
      routing_weight: Number(opts.weight),
      project: opts.project,
      area: opts.area,
      team: opts.team,
      bus_version: packageVersion(),
    };
    const a = opts.autoWakeFrom === undefined ? register(registration)
      : await joinWithAutoWake(registration, opts.autoWakeFrom, opts.wakeHost, opts.conversationId, undefined, opts.sessionReplies);
    if (!a) return; // Monitor stdout is reserved for incoming notifications.
    console.log(`${kleur.green("registered")} ${a.name}`);
    if (opts.autoWakeFrom) console.log(`Auto-wake armed for @${opts.autoWakeFrom}. Stop with agent-bus pause ${a.name}.`);
    if (a.scope_summary !== undefined) {
      const s = a.scope_summary;
      console.log(kleur.gray(`scope summary: handoffs=${s.pinned_handoffs} risks=${s.pinned_risks} open=${s.open_tasks} blocked=${s.blocked_tasks} recent_decisions=${s.recent_decisions_7d} recent_memories=${s.recent_memories_7d}`));
    }
    if (a.suggested_next_actions !== undefined && a.suggested_next_actions.length > 0) {
      console.log(kleur.bold("Suggested next actions:"));
      console.log(formatList(a.suggested_next_actions));
    }
  });

program
  .command("delete-team <team>")
  .description("Remove a team from live boards by unregistering members and detaching preserved history from the team")
  .option("--project <name>", "project scope (default current repo; use 'all' for global)")
  .option("--area <name>", "area scope (use 'all' for every area)")
  .option("--release-tasks", "reopen active tasks in this team")
  .option("--force", "force cleanup; currently equivalent to --release-tasks for active work")
  .action((team: string, opts: { project?: string; area?: string; releaseTasks?: boolean; force?: boolean }) => {
    const scope = resolveScopeOptions(opts.project, opts.area);
    const result = deleteTeam({
      team,
      project: scope.project ?? undefined,
      area: scope.area ?? undefined,
      release_tasks: opts.releaseTasks,
      force: opts.force,
    });
    console.log(`${kleur.green("deleted team")} ${team}`);
    console.log(`removed members: ${result.removed_agents.length > 0 ? result.removed_agents.join(", ") : "none"}`);
    if (result.released_tasks.length > 0) {
      console.log(`released tasks: ${result.released_tasks.map((id) => `#${id}`).join(", ")}`);
    }
    console.log(`detached history: ${Object.entries(result.unscoped).map(([table, count]) => `${table}=${count}`).join(", ")}`);
  });

program
  .command("poll-inbox")
  .description("Used by the Claude Code Stop hook — emits a block-decision when messages are pending or session is in listener mode")
  .requiredOption("--agent <name>", "the agent name to poll for")
  .option("--team <name>", "only poll messages for this team (use 'all' for every team)")
  .option("--session <id>", "Claude Code session id (enables listener-mode auto-resume)")
  .action(async (opts: { agent: string; team?: string; session?: string }) => {
    await pollInbox(opts.agent, opts.session, normalizeTeamOption(opts.team));
  });

program
  .command("mark-listening")
  .description("Record that a Claude Code session is in listener mode (used by /listen)")
  .requiredOption("--session <id>", "Claude Code session id")
  .requiredOption("--agent <name>", "agent name this session is listening as")
  .action((opts: { session: string; agent: string }) => {
    markListening(opts.session, opts.agent);
    console.log(`marked session ${opts.session} as listener for '${opts.agent}'`);
  });

program
  .command("unmark-listening")
  .description("Remove the listener marker for a session (used when /listen exits)")
  .requiredOption("--session <id>", "Claude Code session id")
  .action((opts: { session: string }) => {
    unmarkListening(opts.session);
    console.log(`unmarked session ${opts.session}`);
  });

program
  .command("install-hook")
  .description("Install a Claude Code Stop hook that auto-delivers inbox on each turn end")
  .requiredOption("--agent <name>", "agent name to poll for")
  .action((opts: { agent: string }) => {
    installHook(opts.agent);
  });

program
  .command("uninstall-hook")
  .description("Remove the agent-bus Stop hook from ~/.claude/settings.json")
  .action(() => {
    uninstallHook();
  });

program
  .command("listen-prompt <agent>")
  .description("Print the listener-mode prompt for any MCP-speaking agent (Codex, Claude Desktop, Cursor, etc.)")
  .action((agent: string) => {
    process.stdout.write(listenPrompt(agent));
  });

program.parseAsync(process.argv).catch((err) => {
  console.error(kleur.red("error:"), err instanceof Error ? err.message : err);
  process.exit(1);
});

function formatList(values: string[]): string {
  return values.length === 0 ? "  - none" : values.map((value) => `  - ${value}`).join("\n");
}

function splitList(value: string): string[] {
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function parseJsonObject(value: string, label: string): Record<string, unknown> {
  const parsed = JSON.parse(value) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${label} must be a JSON object`);
  }
  return parsed as Record<string, unknown>;
}
