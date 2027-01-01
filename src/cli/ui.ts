import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import kleur from "kleur";
import {
  activityTimeline,
  cockpit,
  deleteTeam,
  directory,
  getKnowledge,
  getMessage,
  getMemoryJob,
  listMemoryJobs,
  lookupLocalMemoryJobDuplicate,
  listDecisions,
  listMemories,
  dashboardTasks,
  listTasks,
  messagePage,
  messageThread,
  recentMessages,
  receiverCheckOperatorForm,
  receiverCheckStartAsOperator,
  receiverCheckGet,
  publishLocalMemoryJob,
  removeAgent,
  reviewLocalMemoryJob,
  scopes,
  taskResult,
  readyTaskIds,
  timeseries,
  whois,
  writeLocalGoalStatus,
  writeLocalQuestion,
  type MessagePreview,
} from "../bus.js";
import { BusError } from "../util/errors.js";
import { dbPath } from "../util/paths.js";
import { packageVersion } from "../util/package-info.js";
import { resolveScopeOptions, type ScopeOptions } from "./project-scope.js";
import { contextClientJs, contextCss, contextResponse, escapeContext as esc, localGoalForm, localQuestionForm } from "./context-ui.js";
import { isWorkEvidenceUrl, type MessageWork } from "../core/message-work.js";
import { workRows, withWorkPreview } from "./message-work.js";
import { historyPage } from "./history-ui.js";
import { handleSemanticUi } from "./semantic-ui.js";
import { memoryJobsClient, memoryJobsPage, memoryReviewConflictPage, parseMemoryPublishRequest, parseMemoryReviewRequest } from "../ui/memory-jobs.js";
import { threadDigestPage } from "./thread-digest-ui.js";
import { attemptDrawerScript, taskAttemptPage } from "./work-attempts-ui.js";
import { assessmentFormPage } from "./knowledge-assessment-ui.js";
import { assessKnowledgeAsOperator } from "../bus.js";
import { receiverCheckDialog, receiverCheckCss, receiverCheckClientJs } from "./receiver-check-ui.js";
import { approvedPlansHtml, approvedPlansCss, approvedPlansJs, approvedPlansRead, approvedPlansWrite } from "./approved-plans-ui.js";
import { liveCss, liveScript } from "../core/live-view.js";
import { readProjectPulse } from "../bus.js";
import { workspaceHeader, workspaceIcons } from "./workspace-ui.js";
import { workspaceClient } from "./workspace-client.js";
import { uiCss, uiJs } from "../ui-assets.generated.js";
import { memoryOverview, memoryOverviewCss, memoryOverviewClient, memoryLocalClient } from "./memory-overview.js";
import { teamSetupClient, teamSetupCss } from "./team-setup-ui.js";
import { overviewClient, overviewCss, overviewSummary } from "./team-overview.js";
import { autonomyCss, autonomyScript } from "./autonomy-ui.js";
import { workspaceCss } from "./workspace-style.js";
import { handleHumanApi } from "./human-api.js";
import { handleCoordination } from "../core/coordination.js";
import { autonomy } from "../bus.js";
import { composerClient, composerCss } from "./conversation-composer.js";
import { teamDeskCss, teamDeskScript } from "../core/team-desk.js";
import { taskBoardScript, taskToolbar } from "./task-board.js";
import { taskClient, taskDialog, taskStyles } from "./dashboard-tasks.js";

export interface UiOptions {
  host?: string;
  port?: number;
  project?: string;
  area?: string;
  team?: string;
  open?: boolean;
}

interface UiState {
  scope: ScopeOptions;
  generated_at: number;
  version: string;
  db_path: string;
  agents: ReturnType<typeof directory>;
  cockpit: ReturnType<typeof cockpit>;
  activity: ReturnType<typeof activityTimeline>;
  messages: MessagePreview[];
  tasks: ReturnType<typeof listTasks>;
  memories: ReturnType<typeof listMemories>;
  decisions: ReturnType<typeof listDecisions>;
  stats: {
    online: number;
    working: number;
    blocked: number;
    waiting_review: number;
    active_tasks: number;
    open_tasks: number;
    done_tasks: number;
    unread_messages: number;
    attention: number;
  };
}

export async function startUi(opts: UiOptions = {}): Promise<void> {
  const host = opts.host ?? "127.0.0.1";
  const port = opts.port ?? 8787;
  const scope = resolveScopeOptions(opts.project, opts.area, opts.team);
  const server = createUiServer(scope);
  await new Promise<void>((resolveStart, rejectStart) => {
    server.once("error", rejectStart);
    server.listen(port, host, () => {
      server.off("error", rejectStart);
      resolveStart();
    });
  });
  const address = server.address();
  const boundPort = address && typeof address !== "string" ? address.port : port;
  const url = `http://${host.includes(":") ? "[" + host + "]" : host}:${boundPort}`;
  console.log(kleur.green("agent-bus ui · Local workspace"));
  console.log(`url: ${url}`);
  console.log(`default scope: project=${scope.project ?? "-"} area=${scope.area ?? "-"} team=${scope.team ?? "-"}`);
  console.log(kleur.gray("(switch projects/teams live in the browser — no restart needed)"));
  console.log(`db: ${dbPath()}`);
  console.log(kleur.gray("Press Ctrl+C to stop."));
  if (opts.open !== false) {
    void import("node:child_process").then(({ spawn }) => {
      const child = spawn("open", [url], { stdio: "ignore", detached: true });
      child.unref();
    }).catch(() => undefined);
  }
}

export function createUiServer(scope: ScopeOptions = {}): ReturnType<typeof createServer> {
  const writeToken = randomBytes(32).toString("hex");
  return createServer((req, res) => { void handleRequest(req, res, scope, writeToken); });
}

function localGoalRequestAllowed(req: IncomingMessage, writeToken: string, write: boolean): boolean {
  try {
    const target = new URL(`http://${req.headers.host}`);
    const loopback = ["127.0.0.1", "localhost", "[::1]"];
    if (target.username || target.password || target.pathname !== "/" || target.search || target.hash ||
        !loopback.includes(target.hostname) || Number(target.port || 80) !== req.socket.localPort ||
        !["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "")) return false;
    if (req.headers["sec-fetch-site"] === "cross-site" || req.headers.origin && req.headers.origin !== target.origin) return false;
    if (!write) return req.headers["x-agent-bus-ui"] === "read";
    return req.headers.origin === target.origin && req.headers["x-agent-bus-ui"] === writeToken &&
      req.headers["content-type"]?.split(";", 1)[0]?.trim().toLowerCase() === "application/json";
  } catch { return false; }
}

function localProposalRequestAllowed(req: IncomingMessage, write: boolean): boolean {
  const port = req.socket.localPort;
  if (!port || !["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "")) return false;
  const host = req.headers.host?.toLowerCase();
  if (req.headersDistinct.host?.length !== 1 || !["localhost", "127.0.0.1", "[::1]"].some(name =>
    host === name + ":" + port || port === 80 && host === name)) return false;

  // Address-bar and bookmark navigations have no Origin and may have no Referer.
  const site = req.headers["sec-fetch-site"];
  if (site !== undefined && site !== "same-origin" && (write || site !== "none")) return false;
  const origin = new URL("http://" + host).origin;
  if (["origin", "referer", "sec-fetch-site"].some(k => (req.headersDistinct[k]?.length ?? 0) > 1)) return false;
  if ((write || req.headers.origin !== undefined) && req.headers.origin !== origin) return false;
  try { return req.headers.referer === undefined || new URL(req.headers.referer).origin === origin; }
  catch { return false; }
}

async function postProposalAction(req: IncomingMessage, res: ServerResponse, url: URL, writeToken: string) {
  const reject = (status: number, message: string) => send(res, status, message, "text/plain; charset=utf-8");
  if (req.headersDistinct["content-type"]?.length !== 1 ||
      !/^application\/x-www-form-urlencoded(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i.test(req.headers["content-type"] ?? "") ||
      req.headers["content-encoding"] !== undefined) return reject(415, "Expected a UTF-8 form.");
  const maxBytes = 1024;
  if (Number(req.headers["content-length"]) > maxBytes) return reject(413, "Review form too large.");
  let parsed: ReturnType<typeof parseMemoryReviewRequest> | ReturnType<typeof parseMemoryPublishRequest>;
  try {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req.iterator({destroyOnReturn:false})) {
      size += chunk.length;
      if (size > maxBytes) { req.resume(); return reject(413, "Review form too large."); }
      chunks.push(chunk);
    }
    const raw = new TextDecoder("utf-8", {fatal:true}).decode(Buffer.concat(chunks));
    // URLSearchParams alone replaces malformed percent-encoded UTF-8 with U+FFFD.
    decodeURIComponent(raw);
    decodeURIComponent(url.search);
    const parse = url.searchParams.has("publish_key") ? parseMemoryPublishRequest : parseMemoryReviewRequest;
    parsed = parse(url, new URLSearchParams(raw));
  } catch { return reject(400, "Invalid proposal form or query."); }
  const supplied = Buffer.from(parsed.token ?? ""), expected = Buffer.from(writeToken);
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return reject(403, "Invalid review token.");
  const detailUrl = new URL(url);
  if (detailUrl.searchParams.has("publish_key")) detailUrl.searchParams.delete("publish_key");
  if ("key" in parsed.input) publishLocalMemoryJob(parsed.input);
  else reviewLocalMemoryJob(parsed.input);
  res.setHeader("location", "/memory-jobs" + detailUrl.search);
  send(res, 303, "", "text/plain");
}

function sendProposalError(res: ServerResponse, error: unknown, url: URL, isPost: boolean): void {
  const plain = (status: number, message: string) => send(res, status, message, "text/plain; charset=utf-8");
  // JSON and SQLite diagnostics may contain stored workspace data.
  if (error instanceof BusError) {
    switch (error.code) {
      case "MEMORY_JOB_CONFLICT":
        return isPost ? send(res, 409, memoryReviewConflictPage(url), "text/html; charset=utf-8")
          : plain(409, "Proposal preview conflicts with the current record.");
      case "MEMORY_JOB_NOT_FOUND": return plain(404, "Proposal not found in this scope.");
      case "MEMORY_JOB_FORBIDDEN": return plain(403, "Proposal action is not permitted.");
      case "MEMORY_JOB_DISABLED": return plain(403, "Memory maintenance is disabled.");
      case "INVALID_INPUT": return plain(400, "Invalid proposal data or request.");
    }
  }
  plain(500, "Proposal unavailable.");
}

// Stable across heartbeats, but not a re-registration or a change of scope.
// Bind the dialog to exactly the identities shown, without sending session IDs in headers.
function roleRosters(agents: ReturnType<typeof whois>): Map<string, string> {
  const groups = new Map<string, string[]>();
  for (const a of agents) {
    const key = JSON.stringify([a.project, a.team, a.area]);
    const rows = groups.get(key) ?? [];
    rows.push(JSON.stringify([a.name, a.registered_at, a.session_id, a.paused, a.role, a.capabilities]));
    groups.set(key, rows);
  }
  const versions = new Map<string, string>();
  for (const [key, rows] of groups) {
    versions.set(key, createHash("sha256").update(JSON.stringify([key, rows.sort()])).digest("hex"));
  }
  return versions;
}

async function handleRequest(req: IncomingMessage, res: ServerResponse, defaultScope: ScopeOptions, writeToken: string): Promise<void> {
  const url = new URL(req.url ?? "/", "http://agent-bus.local");
  try {
    if (url.pathname === "/api/autonomy") {
      res.setHeader("cache-control","no-store");
      const write = req.method === "POST";
      if (!write && req.method !== "GET") return sendJson(res,{error:{message:"Unsupported method."}},405);
      if (!localGoalRequestAllowed(req,writeToken,write))
        return sendJson(res,{error:{message:"Use the local dashboard."}},403);
      try {
        const input = write ? await readJsonBody(req) : {action:"overview", project:url.searchParams.get("project"),
          team:url.searchParams.get("team") || undefined};
        return sendJson(res,{...autonomy(input,"operator"),write_token:writeToken});
      } catch (error) {
        return sendJson(res,{error:{message:error instanceof BusError ? error.message : "Invalid autonomy request."}},400);
      }
    }
    if (url.pathname.startsWith("/api/human/") || url.pathname === "/api/coordination") {
      res.setHeader("cache-control", "no-store");
      if (!localGoalRequestAllowed(req, writeToken, req.method !== "GET")) {
        return sendJson(res, { error: { code: "FORBIDDEN", message: "Use the local dashboard." } }, 403);
      }
      const roster = req.headers["x-agent-bus-roster"];
      if (url.pathname === "/api/coordination") {
        const q = url.searchParams;
        const project = q.get("project") ?? "";
        const key = JSON.stringify([project, q.get("team") || null, q.get("area") || null]);
        return await handleCoordination(req, res, url, writeToken,
          () => roster === undefined || roster === roleRosters(whois({ project })).get(key));
      }
      return await handleHumanApi(req, res, url, writeToken);
    }
    if (await handleSemanticUi(req, res, url, writeToken, {
      navigationAllowed: () => localProposalRequestAllowed(req, false),
      postAllowed: () => localGoalRequestAllowed(req, writeToken, true) && localProposalRequestAllowed(req, true),
    })) return;
    if (["/plans","/plans.css","/api/plans"].includes(url.pathname)) {
      if (req.method !== "GET" || !localProposalRequestAllowed(req,false)) return send(res,403,"Local navigation required","text/plain");
      if (url.pathname==="/api/plans") {
        if (!localGoalRequestAllowed(req,writeToken,false)) return send(res,403,"Local UI required","text/plain");
        const input:Record<string,string|number>={};
        for(const [key,value] of url.searchParams) {
          if(key in input) return send(res,400,"Duplicate parameter","text/plain");
          input[key]=["after_event","detail_task_id"].includes(key)?Number(value):value;
        }
        try {sendJson(res,{result:readProjectPulse(input)});}
        catch {sendJson(res,{error:"Invalid scope or unavailable plan"},400);}
        return;
      }
      res.setHeader("content-security-policy","default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
      res.setHeader("referrer-policy","no-referrer");
      if (url.pathname==="/plans.css") return send(res,200,liveCss,"text/css; charset=utf-8");
      const hash = new URLSearchParams({v:"plans",p:url.searchParams.get("project") || defaultScope.project || "*"});
      for (const [name,field] of [["team","t"],["repo_id","repo_id"],["plan_key","plan_key"]] as const) {
        const value = url.searchParams.get(name) ?? (name === "team" && !url.searchParams.has("project") ? defaultScope.team : undefined);
        if (value) hash.set(field,value);
      }
      res.setHeader("location", "/#" + hash);
      return send(res,302,"","text/plain");
    }
    if (["/approved-plans", "/approved-plans.css", "/approved-plans.js"].includes(url.pathname)) {
      if (req.method !== "GET") { send(res, 405, "Use GET", "text/plain"); return; }
      if (!localProposalRequestAllowed(req, false)) { send(res, 403, "Local navigation required", "text/plain"); return; }
      res.setHeader("content-security-policy", `default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors '${url.searchParams.get("embed") === "1" && req.headers["sec-fetch-site"] === "same-origin" ? "self" : "none"}'`);
      res.setHeader("referrer-policy", "same-origin");
      send(res, 200, url.pathname.endsWith(".css") ? approvedPlansCss : url.pathname.endsWith(".js") ? approvedPlansJs : approvedPlansHtml,
        url.pathname.endsWith(".css") ? "text/css; charset=utf-8" : url.pathname.endsWith(".js") ? "application/javascript; charset=utf-8" : "text/html; charset=utf-8");
      return;
    }
    if (["current", "source", "effects", "plans", "tasks", "preview", "confirm"].some(action => url.pathname === "/api/approved-plans/" + action)) {
      const operation = url.pathname.split("/").at(-1)!, write = operation === "preview" || operation === "confirm";
      if (req.method !== (write ? "POST" : "GET")) { sendJson(res, { error: { code: "METHOD_NOT_ALLOWED", message: "Unsupported plan method" } }, 405); return; }
      if (!localGoalRequestAllowed(req, writeToken, write) || !localProposalRequestAllowed(req, write)) {
        sendJson(res, { error: { code: "FORBIDDEN", message: "Plans require the same-origin loopback UI and its request token" } }, 403); return;
      }
      try {
        if (req.headers["content-encoding"] !== undefined || write && url.search) throw new BusError("INVALID_INPUT", "Encoded requests and write query parameters are not supported");
        sendJson(res, write ? approvedPlansWrite(operation, await readJsonBody(req), writeToken) : approvedPlansRead(url, writeToken));
      } catch (error) {
        sendJson(res, { error: { code: error instanceof BusError ? error.code : "INVALID_INPUT",
          message: error instanceof BusError ? error.message : "Invalid plan request. Inspect the exact scope and required fields again." } }, 400);
      }
      return;
    }
    if (url.pathname === "/memory-jobs") {
      res.setHeader("content-security-policy", "default-src 'none'; style-src 'self' 'unsafe-inline'; script-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
      res.setHeader("referrer-policy", "same-origin");
      if (req.method !== "GET" && req.method !== "POST") { res.setHeader("allow","GET, POST"); send(res,405,"Use GET or POST","text/plain"); return; }
      if (!localProposalRequestAllowed(req, req.method === "POST")) { send(res,403,"Local navigation required.","text/plain"); return; }
      try {
        if (req.method === "POST") { await postProposalAction(req, res, url, writeToken); return; }
        const operatorForm={
          token:writeToken,lookupDuplicate:lookupLocalMemoryJobDuplicate,
          lookupKnowledge:({project,team,key,version}:Parameters<typeof getKnowledge>[0])=>getKnowledge({project,team,key,version}),
        };
        const page=await memoryJobsPage(url,(op,input)=>op==="memory_jobs"?listMemoryJobs(input):getMemoryJob(input),"/","",operatorForm);
        send(res,page.status,page.html,"text/html; charset=utf-8");
      } catch (error) { sendProposalError(res, error, url, req.method === "POST"); }
      return;
    }
    if (["/thread-digest", "/thread-digest/page", "/thread-digest/source"].includes(url.pathname)) {
      if (req.method !== "GET") { send(res, 405, "Use GET", "text/plain"); return; }
      const page = threadDigestPage(url);
      send(res, page.status, page.html, "text/html; charset=utf-8");
      return;
    }
    if (["/history", "/history/search", "/history/source"].includes(url.pathname)) {
      if (req.method !== "GET") { send(res, 405, "Use GET", "text/plain"); return; }
      const page = historyPage(url, renderWork);
      send(res, page.status, page.html, "text/html; charset=utf-8");
      return;
    }
    if (url.pathname === "/" || url.pathname === "/index.html") {
      res.setHeader("content-security-policy", "frame-ancestors 'none'; frame-src 'self'; base-uri 'none'");
      send(res, 200, html(), "text/html; charset=utf-8");
      return;
    }
    if (url.pathname === "/ui-kit.js" || url.pathname === "/ui-kit.css") {
      if (req.method !== "GET") return send(res,405,"Use GET","text/plain");
      return url.pathname.endsWith(".js")
        ? send(res,200,uiJs,"application/javascript; charset=utf-8")
        : send(res,200,uiCss,"text/css; charset=utf-8");
    }
    if (url.pathname === "/app.css") {
      send(res, 200, css(), "text/css; charset=utf-8");
      return;
    }
    if (url.pathname === "/app.js") {
      send(res, 200, js(), "application/javascript; charset=utf-8");
      return;
    }
    if (url.pathname === "/api/scopes") {
      sendJson(res, { ...scopes(true), defaultScope });
      return;
    }
    if (["/api/receiver-check/form","/api/receiver-check/start","/api/receiver-check/get"].includes(url.pathname)) {
      const write=url.pathname.endsWith("/start");
      if(req.method!==(write?"POST":"GET")){sendJson(res,{error:{code:"METHOD_NOT_ALLOWED",message:"Unsupported diagnostic method"}},405);return;}
      if(!localGoalRequestAllowed(req,writeToken,write)){sendJson(res,{error:{code:"FORBIDDEN",message:"Diagnostics require the same-origin loopback UI and its request token"}},403);return;}
      try {
        if(req.headers["content-encoding"]!==undefined)throw new BusError("INVALID_INPUT","Encoded diagnostic requests are not supported");
        if(write){
          if(url.search)throw new BusError("INVALID_INPUT","Diagnostic writes do not accept query parameters");
          sendJson(res,receiverCheckStartAsOperator(await readJsonBody(req)));
        }else{
          if(new Set(url.searchParams.keys()).size!==[...url.searchParams.keys()].length)throw new BusError("INVALID_INPUT","Duplicate diagnostic fields");
          const input:Record<string,unknown>=Object.fromEntries(url.searchParams);
          if(url.pathname.endsWith("/form"))sendJson(res,{input:receiverCheckOperatorForm(input),write_token:writeToken});
          else {if(typeof input.check_id==="string" && /^[1-9][0-9]*$/.test(input.check_id))input.check_id=Number(input.check_id);sendJson(res,receiverCheckGet(input));}
        }
      }catch(error){sendJson(res,{error:{code:error instanceof BusError?error.code:"INVALID_INPUT",message:error instanceof BusError?error.message:"Diagnostic request could not be processed"}},400);}
      return;
    }
    if (url.pathname === "/api/context/assessment-form" || url.pathname === "/api/context/assessment-write") {
      const write = url.pathname.endsWith("assessment-write");
      if (req.method !== (write ? "POST" : "GET")) { sendJson(res, { error: { code:"METHOD_NOT_ALLOWED",message:"Unsupported assessment method" } },405); return; }
      if (!localGoalRequestAllowed(req,writeToken,write)) { sendJson(res,{error:{code:"FORBIDDEN",message:"Assessment editing requires the same-origin loopback UI and its request token"}},403);return; }
      if (!write) sendJson(res,{...assessmentFormPage(url),write_token:writeToken});
      else {
        if (url.search) throw new BusError("INVALID_INPUT","Assessment writes do not accept query parameters.");
        let body: Record<string, unknown>;
        try { body=await readJsonBody(req); } catch { throw new BusError("INVALID_INPUT","Expected a JSON assessment object within 64 KiB"); }
        sendJson(res,assessKnowledgeAsOperator(body));
      }
      return;
    }
    if (url.pathname === "/api/context/goal-form" || url.pathname === "/api/context/goal-write") {
      const write = url.pathname.endsWith("goal-write");
      if (req.method !== (write ? "POST" : "GET")) { sendJson(res, { error: { code: "METHOD_NOT_ALLOWED", message: "Unsupported goal method" } }, 405); return; }
      if (!localGoalRequestAllowed(req, writeToken, write)) { sendJson(res, { error: { code: "FORBIDDEN", message: "Goal editing requires the same-origin loopback UI and its request token" } }, 403); return; }
      if (!write) sendJson(res, { ...localGoalForm(url), write_token: writeToken });
      else {
        let body: Record<string, unknown>;
        try { body = await readJsonBody(req); } catch { throw new BusError("INVALID_INPUT", "Expected a JSON goal object within 64 KiB"); }
        sendJson(res, writeLocalGoalStatus(body));
      }
      return;
    }
    if (url.pathname === "/api/context/question-form" || url.pathname === "/api/context/question-write") {
      const write = url.pathname.endsWith("question-write");
      if (req.method !== (write ? "POST" : "GET")) { sendJson(res, { error: { code: "METHOD_NOT_ALLOWED", message: "Unsupported question method" } }, 405); return; }
      if (!localGoalRequestAllowed(req, writeToken, write)) { sendJson(res, { error: { code: "FORBIDDEN", message: "Question editing requires the same-origin loopback UI and its request token" } }, 403); return; }
      if (!write) sendJson(res, { ...localQuestionForm(url), write_token: writeToken });
      else {
        let body: Record<string, unknown>;
        try { body = await readJsonBody(req); } catch { throw new BusError("INVALID_INPUT", "Expected a JSON question object within 64 KiB"); }
        sendJson(res, writeLocalQuestion(body));
      }
      return;
    }
    if (url.pathname.startsWith("/api/context/")) {
      sendJson(res, contextResponse(url, req.method));
      return;
    }
    if (url.pathname === "/api/remove-agent" && req.method === "POST") {
      const body = await readJsonBody(req);
      sendJson(res, removeAgent({
        name: requiredString(body, "name"),
        release_tasks: optionalBoolean(body, "release_tasks"),
        force: optionalBoolean(body, "force"),
      }));
      return;
    }
    if (url.pathname === "/api/delete-team" && req.method === "POST") {
      const body = await readJsonBody(req);
      const project = optionalString(body, "project");
      const area = optionalString(body, "area");
      sendJson(res, deleteTeam({
        team: requiredString(body, "team"),
        project: project === "all" ? "*" : project,
        area: area === "all" ? "*" : area,
        release_tasks: optionalBoolean(body, "release_tasks"),
        force: optionalBoolean(body, "force"),
      }));
      return;
    }
    if (url.pathname === "/api/state") {
      const state = buildState(scopeFromQuery(url, defaultScope), url.searchParams.get("board") === "1");
      // Scope filters do not isolate names. Do not send other teams' session details.
      const setup = url.searchParams.get("setup") === "1";
      sendJson(res, {
        ...state,
        ...(url.searchParams.get("memory") === "1" ? { memory: memoryOverview(state.scope) } : {}),
        ...(url.searchParams.get("overview") === "1" ? { overview: overviewSummary(state.scope, url.searchParams) } : {}),
        ...(setup ? { occupiedNames: whois().map(agent => agent.name) } : {}),
        ...(setup || url.searchParams.get("roster") === "1"
          ? { roleRosters: Object.fromEntries(roleRosters(state.agents)) } : {}),
      });
      return;
    }
    if (url.pathname === "/api/metrics") {
      const scope = scopeFromQuery(url, defaultScope);
      const buckets = url.searchParams.get("buckets");
      const windowH = url.searchParams.get("window_h");
      const days = url.searchParams.get("days");
      sendJson(res, timeseries({
        exact_project: url.searchParams.has("project"),
        unscoped: url.searchParams.has("unscoped"),
        unteamed: url.searchParams.has("unteamed"),
        project: scope.project,
        area: scope.area,
        team: scope.team,
        buckets: buckets ? Number(buckets) : undefined,
        window_ms: windowH ? Number(windowH) * 3600 * 1000 : undefined,
        days: days ? Number(days) : undefined,
      }));
      return;
    }
    if (url.pathname === "/api/messages") {
      const scope = scopeFromQuery(url, defaultScope);
      const before = url.searchParams.get("before");
      const limit = url.searchParams.get("limit");
      sendJson(res, messagePage({
        exact_project: url.searchParams.has("project"),
        unscoped: url.searchParams.has("unscoped"),
        unteamed: url.searchParams.has("unteamed"),
        project: scope.project,
        area: scope.area,
        team: scope.team,
        before_id: before ? Number(before) : undefined,
        limit: limit ? Number(limit) : undefined,
      }));
      return;
    }
    if (url.pathname === "/api/thread") {
      const root = url.searchParams.get("root");
      if (root) {
        const thread = messageThread(Number(root));
        sendJson(res, { ...thread, root: withWorkPreview(thread.root), replies: thread.replies.map(withWorkPreview) });
        return;
      }
    }
    const attempts = /^\/api\/tasks\/(\d+)\/work-attempts$/.exec(url.pathname);
    if (attempts) {
      if (req.method !== "GET") { send(res,405,"Read only","text/plain"); return; }
      sendJson(res,taskAttemptPage(attempts[1]!,url.searchParams));
      return;
    }
    const taskMatch = /^\/api\/tasks\/(\d+)$/.exec(url.pathname);
    if (taskMatch) {
      const result = taskResult(Number(taskMatch[1]));
      sendJson(res, { ...result, task:{...result.task, ready:readyTaskIds([result.task]).has(result.task.id)},
        messages: result.messages.map(withWorkPreview) });
      return;
    }
    const messageMatch = /^\/api\/messages\/(\d+)$/.exec(url.pathname);
    if (messageMatch) {
      const result = getMessage({ message_id: Number(messageMatch[1]), include_content: url.searchParams.get("full") === "1" });
      sendJson(res, "content" in result.message && result.message.work && url.searchParams.get("view") === "work"
        ? { content: result.message.content, html: renderWork(result.message.work) } : result);
      return;
    }
    sendJson(res, { error: { code: "NOT_FOUND", message: "not found" } }, 404);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const code = error instanceof BusError ? error.code : "UI_ERROR";
    sendJson(res, { error: { code, message } }, code === "QUESTION_CONFLICT" || code === "KNOWLEDGE_ASSESSMENT_CONFLICT" || url.pathname === "/api/context/goal-write" && message.startsWith("KNOWLEDGE_VERSION_CONFLICT") ? 409 : code === "KNOWLEDGE_ASSESSMENT_FORBIDDEN" ? 403 : error instanceof BusError ? 400 : 500);
  }
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > 64 * 1024) throw new Error("request body too large");
    chunks.push(buffer);
  }
  if (chunks.length === 0) return {};
  const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("expected JSON object body");
  }
  return parsed as Record<string, unknown>;
}

function requiredString(body: Record<string, unknown>, key: string): string {
  const value = body[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`${key} is required`);
  }
  return value;
}

function optionalString(body: Record<string, unknown>, key: string): string | undefined {
  const value = body[key];
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") throw new Error(`${key} must be a string`);
  return value;
}

function optionalBoolean(body: Record<string, unknown>, key: string): boolean | undefined {
  const value = body[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "boolean") throw new Error(`${key} must be a boolean`);
  return value;
}

// When the browser drives scope (any of project/area/team in the query), honor
// it and default the unspecified dimensions to "all" so a project view spans
// every team. With no scope params we fall back to the server's launch scope.
function scopeFromQuery(url: URL, fallback: ScopeOptions): ScopeOptions {
  const q = url.searchParams;
  if (!q.has("project") && !q.has("area") && !q.has("team")) return fallback;
  const norm = (value: string | null): string | undefined => {
    if (value === null) return undefined;
    return value === "all" || value === "*" ? "*" : value;
  };
  return {
    project: q.has("project") ? norm(q.get("project")) : "*",
    area: q.has("area") ? norm(q.get("area")) : "*",
    team: q.has("team") ? norm(q.get("team")) : undefined,
  };
}

function renderWork(work: MessageWork) {
  return `<section class="message-work"><h3>Reported work</h3><dl>${workRows(work).map(([label, value]) =>
    `<dt>${label}</dt><dd>${esc(value)}</dd>`).join("")}</dl>${work.evidence.length ? `<h4>Reported evidence</h4><ul>${work.evidence.map(e => {
      const ref = isWorkEvidenceUrl(e.ref) ? `<a href="${esc(e.ref)}" target="_blank" rel="noopener noreferrer">${esc(e.ref)}</a>` : `<code>${esc(e.ref)}</code>`;
      return `<li>${esc(e.label)} (${esc(e.kind)})<br>${ref}</li>`;
    }).join("")}</ul>` : ""}</section>`;
}

function buildState(scope: ScopeOptions, forBoard: boolean): UiState {
  const agents = directory(scope);
  const board = cockpit({ ...scope, limit: 80 });
  const activity = activityTimeline({ ...scope, limit: 80 }).map(item =>
    item.source === "message" ? { ...item, message: withWorkPreview(item.message) } : item);
  const rawMessages = recentMessages({ ...scope, limit: 80 });
  const messages = rawMessages.map((message): MessagePreview => {
    const truncated = message.content.length > 360;
    const { content, ...metadata } = withWorkPreview(message);
    return {
      ...metadata,
      content_preview: truncated ? content.slice(0, 360) : content,
      content_length: content.length,
      truncated,
    };
  });
  const listed = forBoard ? dashboardTasks(scope) : listTasks({ ...scope, include_terminal: true, limit: 120 });
  const ready = readyTaskIds(listed);
  const tasks = listed.map(t => ({...t, ready:ready.has(t.id)}));
  const memories = listMemories({ ...scope, pinned: true, limit: 12 });
  const decisions = listDecisions({ ...scope, limit: 12 });
  const attention =
    board.board.blocked_tasks.length +
    board.board.stale_tasks.length +
    board.board.overdue_tasks.length +
    board.board.checkin_due_tasks.length +
    board.board.waiting_review.length +
    board.board.waiting_acknowledgement.length +
    board.board.scope_conflicts.length;
  return {
    scope,
    generated_at: Date.now(),
    version: packageVersion(),
    db_path: dbPath(),
    agents,
    cockpit: board,
    activity,
    messages,
    tasks,
    memories,
    decisions,
    stats: {
      online: agents.filter((agent) => agent.presence === "online").length,
      working: agents.filter((agent) => agent.status === "working").length,
      blocked: agents.filter((agent) => agent.status === "blocked").length,
      waiting_review: agents.filter((agent) => agent.status === "waiting_review").length,
      active_tasks: board.board.active_tasks.length,
      open_tasks: board.board.open_tasks.length,
      done_tasks: tasks.filter((task) => ["completed", "failed", "canceled"].includes(task.state)).length,
      unread_messages: messages.filter((message) => message.status === "pending").length,
      attention,
    },
  };
}

function sendJson(res: ServerResponse, body: unknown, status = 200): void {
  send(res, status, JSON.stringify(body), "application/json; charset=utf-8");
}

function send(res: ServerResponse, status: number, body: string, contentType: string): void {
  res.writeHead(status, {
    "content-type": contentType,
    "cache-control": "no-store",
  });
  res.end(body);
}

function html(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Agent Bus Local</title>
  <link rel="stylesheet" href="/app.css" />
  <link rel="stylesheet" href="/ui-kit.css" />
</head>
<body>
  ${workspaceHeader()}
    <main class="center">
      <div class="chat-card">
        <div class="chat-head" id="mainHead"></div>
        <div class="scroller" id="mainBody"></div>
        <div class="chat-foot" id="mainFoot"></div>
      </div>
    </main>
  </div>
  <div class="drawer-wrap" id="drawer"></div>
  <div class="pal-wrap" id="pal"></div>
  <dialog id="workDialog" aria-labelledby="workHeading"><form method="dialog"><h2 id="workHeading">Message</h2><button>Close</button></form><div data-work-body></div></dialog>
  ${taskDialog}
  ${receiverCheckDialog}
  <script src="/ui-kit.js"></script>
  <script src="/app.js"></script>
</body>
</html>`;
}

function css(): string {
  return `
h1,h2,h3,h4,p{margin:0}.mono{font-family:var(--mono)}
.empty{color:var(--muted);font-size:14px;padding:30px;text-align:center}
.chat-head{display:flex;align-items:center;justify-content:space-between;padding:13px 16px;border-bottom:1px solid var(--line-soft)}
.chat-head .ttl{font-size:15px;font-weight:700;display:flex;align-items:center;gap:9px}
.chat-head .members{display:flex}
.mini-ava{width:24px;height:24px;border-radius:50%;border:2px solid var(--panel);margin-left:-8px;display:grid;place-items:center;font-size:9px;font-weight:800;color:#04130f}
.chat-head .meta{font-size:12px;color:var(--muted)}
.view-head{display:flex;align-items:center;justify-content:space-between;width:100%}
.view-head .vt{font-size:16px;font-weight:740;display:flex;align-items:center;gap:9px}
.view-head .vsub{font-size:12px;color:var(--muted)}
.scroller{flex:1;overflow-y:auto;padding:8px 0}
.scroller::-webkit-scrollbar{width:9px}.scroller::-webkit-scrollbar-thumb{background:#222c38;border-radius:5px;border:2px solid var(--panel)}
.loadmore{display:flex;justify-content:center;padding:10px}
.loadmore button{background:var(--panel-2);border:1px solid var(--line-soft);color:var(--muted);border-radius:999px;padding:7px 16px;font-size:12px;cursor:pointer}
.loadmore button:hover{color:var(--text);border-color:var(--line)}
.daydiv{display:flex;align-items:center;gap:12px;color:var(--soft);font-size:11px;padding:10px 20px;text-transform:uppercase;letter-spacing:.08em}
.daydiv:before,.daydiv:after{content:"";flex:1;height:1px;background:var(--line-soft)}
.grp{display:grid;grid-template-columns:44px 1fr;gap:11px;padding:5px 18px 3px}
.grp .ava{width:34px;height:34px;border-radius:11px;display:grid;place-items:center;font-size:12px;font-weight:800;color:#04130f;margin-top:3px;position:relative}
.grp .ava.online:after{content:"";position:absolute;right:-2px;bottom:-2px;width:10px;height:10px;border-radius:50%;background:var(--green);border:2px solid var(--panel)}
.grp .col{min-width:0}
.grp .head{display:flex;align-items:baseline;gap:9px;margin-bottom:4px}
.grp .nm{font-size:13.5px;font-weight:700}.grp .role{font-size:10px;color:var(--soft);border:1px solid var(--line-soft);border-radius:999px;padding:1px 7px}
.grp .tm{font-family:var(--mono);font-size:10.5px;color:var(--soft)}
.bub{background:var(--panel-2);border:1px solid var(--line-soft);border-radius:5px 13px 13px 13px;padding:9px 13px;font-size:13.5px;line-height:1.5;color:#d4dde7;margin-bottom:6px;max-width:82%;width:fit-content}
.grp.self .bub{background:rgba(58,214,182,.08);border-color:rgba(58,214,182,.18)}
.bub.ask{border-left:3px solid var(--amber)}.bub.reply{border-left:3px solid var(--accent)}
.bub .quote{border-left:2px solid var(--soft);padding:3px 0 3px 9px;margin-bottom:7px;font-size:12px;color:var(--muted)}.bub .quote b{color:var(--text)}
.kind-row{display:flex;gap:7px;margin-top:7px;align-items:center}
.kpill{font-size:9.5px;border-radius:999px;padding:2px 8px;border:1px solid var(--line);color:var(--muted);font-weight:600}
.kpill.ask{color:var(--amber);border-color:rgba(244,192,106,.4)}.kpill.reply{color:var(--accent);border-color:rgba(58,214,182,.4)}
.kpill.msg{color:var(--blue);border-color:rgba(110,168,254,.4)}
.kpill.task{color:var(--purple);border-color:rgba(199,155,255,.4)}
.kpill.await{color:var(--amber);background:rgba(244,192,106,.08)}.kpill.done{color:var(--green);border-color:rgba(98,217,138,.4)}
.bub.msg{border-left:3px solid rgba(110,168,254,.45)}
.bub.task{border-left:3px solid var(--purple)}
.bub .task-chip{font-family:var(--mono);font-size:10px;color:var(--purple);border:1px solid rgba(199,155,255,.4);border-radius:999px;padding:2px 8px;cursor:pointer;background:rgba(199,155,255,.08)}
.bub .task-chip:hover{color:var(--text);border-color:var(--purple)}
.bub .bub-text{overflow-wrap:anywhere;display:block}
.bub .bub-text .md-h{font-weight:700;color:var(--text);margin:9px 0 3px;font-size:13px}
.bub .bub-text .md-sp{height:6px}
.bub .bub-text ul{margin:5px 0;padding-left:18px}
.bub .bub-text li{margin:2px 0}
.bub .bub-text code{font-family:var(--mono);font-size:12px;background:rgba(255,255,255,.06);border:1px solid var(--line-soft);border-radius:5px;padding:1px 5px}
.bub .bub-text strong{color:var(--text);font-weight:700}
.bub .collapsed{color:var(--amber);font-size:11px;margin-top:7px;background:rgba(244,192,106,.06);border:1px solid rgba(244,192,106,.22);border-radius:8px;padding:6px 10px;cursor:pointer}
.bub .collapsed:hover{background:rgba(244,192,106,.12)}
.work-preview,.message-work,#workDialog{overflow-wrap:anywhere;min-width:0}.work-preview{display:grid;gap:4px;margin-top:8px;border-top:1px solid var(--line);padding-top:6px;font-size:12px}.work-preview small{color:var(--muted)}
.work-preview button,#workDialog button{justify-self:start;font:inherit;color:var(--blue);background:transparent;border:1px solid var(--line);border-radius:4px;padding:4px 8px;cursor:pointer}
#workDialog{width:min(540px,calc(100% - 24px));max-height:85dvh;padding:16px;color:var(--text);background:var(--panel);border:1px solid var(--line);border-radius:8px}#workDialog::backdrop{background:rgba(0,0,0,.65)}#workDialog form{display:flex;align-items:center;justify-content:space-between}#workDialog h2,#workDialog h3{font-size:16px}#workDialog .work-content{white-space:pre-wrap}
.message-work dl{display:grid;grid-template-columns:minmax(6rem,30%) minmax(0,1fr);gap:6px 12px;font-size:13px}.message-work dt{color:var(--muted)}.message-work dd{margin:0}.message-work ul{padding-left:18px}.message-work li{margin:8px 0}.message-work a{color:var(--blue)}
.bub .id{font-family:var(--mono);font-size:9.5px;color:var(--soft);margin-top:6px}
.bub .replies-link{margin-top:8px;font-size:11.5px;color:var(--blue);cursor:pointer;display:inline-flex;gap:5px;border:1px solid rgba(110,168,254,.3);border-radius:8px;padding:4px 9px;background:rgba(110,168,254,.06)}
.bub .replies-link:hover{border-color:var(--blue);color:var(--text)}
.chat-foot{display:flex;align-items:center;justify-content:space-between;padding:10px 16px;border-top:1px solid var(--line-soft)}
.chat-foot .count{font-family:var(--mono);font-size:11px;color:var(--soft)}
.chat-foot .actions{display:flex;gap:6px;align-items:center}
.chat-foot button{font-family:var(--mono);background:var(--panel-2);border:1px solid var(--line-soft);color:var(--muted);border-radius:7px;padding:5px 11px;font-size:12px;cursor:pointer}
.chat-foot button:hover{color:var(--text);border-color:var(--line)}
.dangerbtn{font-family:var(--mono);background:rgba(255,111,111,.08);border:1px solid rgba(255,111,111,.26);color:var(--red);border-radius:7px;padding:5px 9px;font-size:11px;cursor:pointer}
.dangerbtn:hover{background:rgba(255,111,111,.14);border-color:rgba(255,111,111,.55);color:#ff9a9a}
.promptbtn{font-family:var(--mono);background:rgba(122,162,255,.1);border:1px solid rgba(122,162,255,.32);color:var(--blue);border-radius:7px;padding:4px 9px;font-size:11px;cursor:pointer;white-space:nowrap}
.promptbtn:hover{background:rgba(122,162,255,.18);border-color:rgba(122,162,255,.58);color:#c2d4ff}
.promptbtn.copied{background:rgba(61,214,140,.14);border-color:rgba(61,214,140,.45);color:var(--green)}
.readonly{font-size:11px;color:var(--soft)}
.board{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(190px,1fr);gap:12px;padding:14px 16px;height:100%;align-items:start;overflow-x:auto}
.bcol{background:var(--panel-2);border:1px solid var(--line-soft);border-radius:13px;padding:11px;height:100%;display:flex;flex-direction:column;min-width:0}
.bcol .bhead{display:flex;align-items:center;justify-content:space-between;margin-bottom:10px}
.bcol .bname{font-size:11px;text-transform:uppercase;letter-spacing:.08em;color:var(--muted);display:flex;align-items:center;gap:7px}
.bcol .bdot{width:8px;height:8px;border-radius:50%}
.bcol.todo .bdot{background:var(--soft)}.bcol.accepted .bdot{background:var(--blue)}.bcol.doing .bdot{background:var(--accent)}
.bcol.backlog .bdot{background:var(--muted)}.bcol.testing .bdot{background:var(--amber)}.bcol.review .bdot{background:var(--purple)}.bcol.blocked .bdot{background:var(--red)}.bcol.done .bdot{background:var(--green)}
.bcol .bcount{font-family:var(--mono);font-size:11px;color:var(--soft)}
.bcol .bbody{display:flex;flex-direction:column;gap:9px;overflow-y:auto}
.tcard{background:linear-gradient(180deg,#0f161e,#0c1218);border:1px solid var(--line-soft);border-radius:11px;padding:12px;cursor:pointer;transition:border-color .12s,transform .12s}
.tcard:hover{border-color:var(--line);transform:translateY(-1px)}
.tcard .tid{font-family:var(--mono);font-size:10px;color:var(--accent)}
.tcard .ttitle{font-size:13px;font-weight:600;line-height:1.35;margin-top:4px}
.tcard .trow{display:flex;align-items:center;gap:7px;margin-top:10px;flex-wrap:wrap}
.tcard .owner{display:flex;align-items:center;gap:6px;font-size:11px;color:var(--muted)}
.tcard .oava{width:18px;height:18px;border-radius:6px;display:grid;place-items:center;font-size:8px;font-weight:800;color:#04130f}
.tcard .mtag{font-size:9.5px;border:1px solid var(--line-soft);border-radius:999px;padding:2px 7px;color:var(--soft)}
.tcard .flag{font-size:9.5px;border-radius:999px;padding:2px 7px;font-weight:600}
.flag.blocked{color:var(--red);background:rgba(255,111,111,.1)}.flag.review{color:var(--purple);background:rgba(199,155,255,.1)}.flag.stale{color:var(--amber);background:rgba(244,192,106,.1)}
.bempty{font-size:11px;color:var(--soft);text-align:center;padding:14px;border:1px dashed var(--line-soft);border-radius:9px}
.tlfeed{padding:6px 18px}
.tlitem{display:grid;grid-template-columns:18px 1fr;gap:12px;padding-bottom:14px;position:relative}
.tlitem:before{content:"";position:absolute;left:8px;top:16px;bottom:0;width:1px;background:var(--line-soft)}
.tlitem:last-child:before{display:none}
.tlitem .td{width:12px;height:12px;border-radius:50%;border:3px solid var(--panel);margin-top:3px;background:var(--accent)}
.tlitem .td.message{background:var(--blue)}.tlitem .td.task_event{background:var(--accent)}.tlitem .td.decision{background:var(--purple)}.tlitem .td.test_result{background:var(--green)}.tlitem .td.memory{background:var(--amber)}
.tlitem .tx{font-size:13px;color:#d4dde7;line-height:1.45}.tlitem .tx .src{font-size:10px;color:var(--soft);text-transform:uppercase;letter-spacing:.06em;margin-right:8px}
.tlitem .tts{font-family:var(--mono);font-size:10px;color:var(--soft);margin-top:3px}
.people{padding:8px 18px}
.pgroup{margin-bottom:18px}
.people h3{font-size:14px;color:var(--text);margin:0 0 4px;display:flex;gap:8px;align-items:center}
.people h3 span{font-weight:500;color:var(--muted)}
.roster-actions{display:flex;align-items:center;flex-wrap:wrap;gap:6px}
body[data-view=people] :is(.roster-actions,.pacts) button{min-height:36px;min-width:36px;font-size:13px;max-width:100%;white-space:normal}
body[data-view=people] .pacts{flex-wrap:wrap}
.people .person .ps{font-size:12px}
.people .person .ps.muted{color:var(--muted);opacity:1}
body[data-view=people] .dangerbtn{color:var(--red)}
.activity-feed{list-style:none;margin:0;padding-inline-start:var(--gutter)}
.activity-feed .tlitem{grid-template-columns:18px minmax(0,1fr)}
.activity-feed .tlitem :is(.tts,.tx .src){color:var(--muted)}
.activity-feed .tts{display:block}
.activity-feed summary{color:var(--accent);cursor:pointer;padding:6px 0;width:fit-content;max-width:100%}
.activity-feed details p{white-space:pre-wrap;margin:0}
@media(max-width:700px),(pointer:coarse){
 body[data-view=people] :is(.roster-actions,.pacts) button,.activity-feed :is(button,summary){min-height:44px;min-width:44px}
 .activity-feed summary{padding-block:12px}
}
@media(prefers-reduced-motion:reduce){.people .ps.listening i{animation:none}}
.person{display:grid;grid-template-columns:34px 1fr auto;gap:11px;align-items:center;padding:10px 0;border-bottom:1px solid var(--line-soft)}
.person .pava2{width:34px;height:34px;border-radius:11px;display:grid;place-items:center;font-size:12px;font-weight:800;color:#04130f;position:relative}
.person .pava2.online:after{content:"";position:absolute;right:-2px;bottom:-2px;width:10px;height:10px;border-radius:50%;background:var(--green);border:2px solid var(--panel)}
.person .pava2.stale:after{content:"";position:absolute;right:-2px;bottom:-2px;width:10px;height:10px;border-radius:50%;background:var(--amber);border:2px solid var(--panel)}
.person .pn{font-size:13.5px;font-weight:650}.person .pm{font-size:11px;color:var(--muted);margin-top:2px}
.person .pacts{display:flex;align-items:center;gap:7px;justify-content:flex-end}
.person .ps{font-size:11px;border:1px solid var(--line);border-radius:999px;padding:3px 9px;color:var(--muted)}
.ps.working{color:var(--accent);border-color:rgba(58,214,182,.4)}.ps.blocked{color:var(--red);border-color:rgba(255,111,111,.4)}.ps.waiting_review{color:var(--purple);border-color:rgba(199,155,255,.4)}.ps.sleeping{color:var(--soft)}
.ps.muted{color:var(--soft);border-color:var(--line-soft);opacity:.8}
.attnfull{padding:10px 18px;display:grid;gap:10px}
.afrow{display:grid;grid-template-columns:96px 1fr auto;gap:14px;align-items:center;background:var(--panel-2);border:1px solid var(--line-soft);border-left:3px solid var(--line);border-radius:12px;padding:14px 16px}
.afrow.stale{border-left-color:var(--amber)}.afrow.review{border-left-color:var(--purple)}.afrow.blocked{border-left-color:var(--red)}.afrow.ack{border-left-color:var(--blue)}.afrow.conflict{border-left-color:var(--red)}
.afrow .afsev{font-size:11px;font-weight:800;letter-spacing:.07em}
.afrow.stale .afsev{color:var(--amber)}.afrow.review .afsev{color:var(--purple)}.afrow.blocked .afsev{color:var(--red)}.afrow.ack .afsev{color:var(--blue)}.afrow.conflict .afsev{color:var(--red)}
.afrow strong{font-size:14px}.afrow p{font-size:12px;color:var(--muted);margin-top:3px}
.afrow .afat{font-family:var(--mono);font-size:11px;color:var(--soft)}
.dec{font-size:12px;color:#c9d2dc;padding:8px 0;border-top:1px solid var(--line-soft);line-height:1.4}
.dec:first-child{border-top:0}.dec small{color:var(--soft);display:block;margin-top:2px}
.drawer-wrap{position:fixed;inset:0;z-index:60;display:none}
.drawer-wrap.open{display:block}
.drawer-bd{position:absolute;inset:0;background:rgba(4,6,9,.55);backdrop-filter:blur(2px)}
.drawer-panel{position:absolute;top:0;right:0;height:100%;width:480px;max-width:94vw;background:var(--panel);border-left:1px solid var(--line);overflow-y:auto;box-shadow:-24px 0 70px rgba(0,0,0,.55);animation:slidein .16s ease}
@keyframes slidein{from{transform:translateX(24px);opacity:.4}to{transform:translateX(0);opacity:1}}
.dk-head{position:relative;padding:20px 22px 16px;border-bottom:1px solid var(--line-soft)}
.dk-id{font-family:var(--mono);font-size:11px;color:var(--accent)}
.dk-title{font-size:18px;font-weight:740;margin-top:6px;line-height:1.25}
.dk-close{position:absolute;top:14px;right:16px;cursor:pointer;color:var(--muted);border:1px solid var(--line);border-radius:8px;padding:4px 10px;background:var(--panel-2);font-size:12px}
.dk-close:hover{color:var(--text);border-color:var(--accent)}
.dk-meta{display:flex;gap:8px;flex-wrap:wrap;margin-top:13px}
.dk-body{padding:18px 22px 30px;display:grid;gap:20px}
#workAttempts{min-width:0;font-size:13px;text-transform:none;letter-spacing:0;color:var(--text)}
#workAttempts summary{cursor:pointer;font-weight:600;padding:6px 0}
#workAttempts .dec{margin:0}
#workAttempts button{font:inherit;color:var(--muted);background:var(--panel-2);border:1px solid var(--line);border-radius:6px;padding:6px 10px;margin:6px 6px 6px 0}
.dl{display:grid;grid-template-columns:108px 1fr;gap:7px 12px;font-size:12.5px;margin:0}
.dl dt{color:var(--soft)}.dl dd{margin:0;color:var(--text);overflow-wrap:anywhere}
.dsec{font-size:11px;text-transform:uppercase;letter-spacing:.09em;color:var(--soft);margin-bottom:10px}
.dmsg{background:var(--panel-2);border:1px solid var(--line-soft);border-radius:10px;padding:10px 12px;margin-bottom:8px}
.dmsg-h{font-size:11.5px;font-weight:600;color:var(--muted)}
.dmsg-b{font-size:12.5px;color:#c9d2dc;margin-top:5px;line-height:1.5;white-space:pre-wrap;overflow-wrap:anywhere}
.flag.overdue{color:var(--red);background:rgba(255,111,111,.16);border:1px solid rgba(255,111,111,.35)}
.flag.checkin{color:var(--amber);background:rgba(244,192,106,.12)}
.bcol.backlog{opacity:.62;border-style:dashed}
.bcol.backlog:hover{opacity:.92}
.kwrap{height:100%;overflow-y:auto;display:flex;flex-direction:column}
.kwrap .board{height:auto;min-height:230px;flex:none}
.mile-h{display:flex;align-items:center;gap:9px;padding:12px 18px 0;font-size:11px;font-weight:800;letter-spacing:.09em;text-transform:uppercase;color:var(--purple)}
.mile-h .mc{font-family:var(--mono);font-weight:600;color:var(--soft)}
.mile-h:after{content:"";flex:1;height:1px;background:var(--line-soft)}
.ps.listening{color:var(--green);border-color:rgba(98,217,138,.45);display:inline-flex;align-items:center;gap:6px}
.ps.listening i{width:7px;height:7px;border-radius:50%;background:var(--green);animation:lpulse 1.6s ease infinite}
@keyframes lpulse{0%,100%{box-shadow:0 0 0 0 rgba(98,217,138,.5)}50%{box-shadow:0 0 0 5px rgba(98,217,138,0)}}
.pm .vwarn{color:var(--amber)}
.chip-toggle{font-family:var(--mono);background:var(--panel-2);border:1px solid var(--line-soft);color:var(--muted);border-radius:999px;padding:4px 11px;font-size:11px;cursor:pointer}
.chip-toggle:hover{color:var(--text);border-color:var(--line)}
.chip-toggle.on{color:var(--accent);border-color:rgba(58,214,182,.4)}
#cmdkBtn{cursor:pointer;max-width:none}
#cmdkBtn:hover{color:var(--text);border-color:var(--accent)}
.pal-wrap{position:fixed;inset:0;z-index:80;display:none}
.pal-wrap.open{display:block}
.pal-bd{position:absolute;inset:0;background:rgba(4,6,9,.6);backdrop-filter:blur(3px)}
.pal-panel{position:absolute;top:14vh;left:50%;transform:translateX(-50%);width:560px;max-width:92vw;background:var(--panel);border:1px solid var(--line);border-radius:14px;overflow:hidden;box-shadow:0 30px 90px rgba(0,0,0,.6)}
.pal-panel input{width:100%;background:transparent;border:0;outline:0;color:var(--text);font:inherit;font-size:15px;padding:15px 18px;border-bottom:1px solid var(--line-soft)}
.pal-list{max-height:46vh;overflow-y:auto;padding:7px}
.pal-row{display:flex;align-items:center;gap:11px;padding:9px 12px;border-radius:9px;cursor:pointer;font-size:13px;color:var(--muted)}
.pal-row.active,.pal-row:hover{background:var(--panel-2);color:var(--text)}
.pal-row .pk{font-size:9.5px;border:1px solid var(--line);border-radius:999px;padding:2px 8px;color:var(--soft);min-width:46px;text-align:center}
.pal-row .pt{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pal-row .ph{font-family:var(--mono);font-size:10px;color:var(--soft)}
.pal-empty{padding:18px;text-align:center;color:var(--soft);font-size:12px}
` + contextCss() + receiverCheckCss + workspaceCss + taskStyles + composerCss + teamDeskCss + autonomyCss + teamSetupCss + overviewCss + memoryOverviewCss;
}

// Task-notification classification — single source of truth shared by the
// client renderer (its regexes are injected into CLIENT_JS from these sources)
// and by tests. A message is a task notification when it opens with a task
// verb or "task #N <state>" AND carries a `task #N` id. Detection is
// content-based (NOT thread_id), because a task's thread can hold the whole
// team conversation.
const TASK_VERB_RE = /^\s*(assigned|pending assignment|acknowledged|claimed|released|reassigned|handed off|canceled|cancelled|reopened)\b/i;
const TASK_STATE_RE = /^\s*task #\d+\s+(working|completed|blocked|in review|review|testing|done)\b/i;

export function classifyTaskMessage(content: string): { isTask: boolean; taskId: number | null } {
  const c = content ?? "";
  const isNotify = TASK_VERB_RE.test(c) || TASK_STATE_RE.test(c);
  const idm = /task #(\d+)/i.exec(c);
  return { isTask: isNotify && idm !== null, taskId: idm ? Number(idm[1]) : null };
}

function js(): string {
  return liveScript + "\n" + memoryJobsClient + "\n" + CLIENT_JS;
}

// Client script served at /app.js. Plain ES5-ish JS using string concatenation
// (no template literals) so it lives safely inside this module's template.
const CLIENT_JS = [
  "var ui={scopes:null,state:null,metrics:null,sel:{project:'*',team:null,view:'overview'},inited:false,hideTaskMsgs:true,",
  "  chat:{msgs:[],cursor:null,hasMore:false,loading:false,scope:'',expanded:{},full:{},atBottom:true}};",
  // task-notification regexes injected from the server's single source of truth (classifyTaskMessage)
  `var TASK_VERB_RE=new RegExp(${JSON.stringify(TASK_VERB_RE.source)},"i"),TASK_STATE_RE=new RegExp(${JSON.stringify(TASK_STATE_RE.source)},"i");`,
  "function api(p){return fetch(p,{cache:'no-store'}).then(function(r){return r.json();});}",
  `function workPreviewHtml(m){
    var w=m&&m.work_preview;if(!w)return '';
    return '<div class="work-preview"><strong>Reported work: '+esc(w.summary)+'</strong><small>Intent: '+esc(w.intent)+' · Action required: '+(w.action_required?'yes':'no')+' · Outcome: '+esc(w.outcome)+' · Production touched: '+esc(w.production_touched)+'</small><button type="button" onclick="openReportedWork('+Number(m.id)+')">View reported work</button></div>';
  }
  function openReportedWork(id){
    var dialog=document.getElementById('workDialog'),body=dialog.querySelector('[data-work-body]'),loading=document.createElement('p');
    loading.textContent='Loading...';body.replaceChildren(loading);document.getElementById('workHeading').textContent='Message #'+id;
    dialog.onclose=function(){if(!dialog.open)body.replaceChildren();};dialog.showModal();
    api('/api/messages/'+id+'?full=1&view=work').then(function(r){
      if(!dialog.open||!loading.isConnected)return;if(!r.html)throw new Error(r.error?r.error.message:'No reported work.');
      body.innerHTML='<p class="work-content">'+esc(r.content)+'</p>'+r.html;
    }).catch(function(e){if(dialog.open&&loading.isConnected)loading.textContent=e.message;});
  }`,
  "function postApi(p,b){return fetch(p,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b||{}),cache:'no-store'}).then(function(r){return r.json();});}",
  "function esc(v){return String(v==null?'':v).replace(/[&<>\"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','\"':'&quot;',\"'\":'&#39;'}[c];});}",
  "function mdInline(s){s=s.replace(/\\*\\*([^*]+)\\*\\*/g,'<strong>$1</strong>');s=s.replace(/`([^`]+)`/g,'<code>$1</code>');return s;}",
  "function md(raw){var e=esc(raw);var lines=e.split('\\n');var out=[];var inList=false;for(var i=0;i<lines.length;i++){var ln=lines[i];var b=ln.match(/^\\s*[-*]\\s+(.+)$/);var h2=ln.match(/^\\s*={2,}\\s*(.+?)\\s*=*\\s*$/);var h1=ln.match(/^(#{1,6})\\s+(.+)$/);if(b){if(!inList){out.push('<ul>');inList=true;}out.push('<li>'+mdInline(b[1])+'</li>');continue;}if(inList){out.push('</ul>');inList=false;}if(h1){out.push('<div class=\"md-h\">'+mdInline(h1[2])+'</div>');continue;}if(h2){out.push('<div class=\"md-h\">'+mdInline(h2[1])+'</div>');continue;}if(ln.trim()===''){out.push('<div class=\"md-sp\"></div>');continue;}out.push('<div>'+mdInline(ln)+'</div>');}if(inList)out.push('</ul>');return out.join('');}",
  "function fmtTime(ms){return new Date(ms).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'});}",
  "function ago(ms){var s=Math.max(0,Math.round((Date.now()-ms)/1000));if(s<60)return s+'s';var m=Math.round(s/60);if(m<60)return m+'m';var h=Math.round(m/60);if(h<24)return h+'h';return Math.round(h/24)+'d';}",
  "function initials(n){n=n||'?';var parts=n.split(/[-_. ]/).filter(Boolean);var a=(parts[0]||n)[0]||'?';var b=parts[1]?parts[1][0]:'';return (a+b).toUpperCase();}",
  "function hue(s){var h=0;s=s||'?';for(var i=0;i<s.length;i++){h=(h*31+s.charCodeAt(i))%360;}return h;}",
  "function ava(name){var a=null;if(ui.state&&ui.state.agents){for(var i=0;i<ui.state.agents.length;i++){if(ui.state.agents[i].name===name){a=ui.state.agents[i];break;}}}var h=hue(name);return {ini:initials(name),grad:'linear-gradient(135deg,hsl('+h+' 68% 56%),hsl('+((h+48)%360)+' 68% 56%))',role:a?(a.role||'agent'):'',online:a?a.presence==='online':false};}",
  "function capGroups(caps){var groups={},order=[];(caps||[]).forEach(function(c){var parts=String(c).split(':'),key=parts.length>1?parts.shift():'cap',val=parts.length?parts.join(':'):c;if(!groups[key]){groups[key]=[];order.push(key);}if(groups[key].indexOf(val)<0)groups[key].push(val);});return order.map(function(k){var vals=groups[k];return k+':'+vals.slice(0,3).join(',')+(vals.length>3?',+'+(vals.length-3):'');}).join(' · ');}",
  "function spark(vals,w,hh){if(!vals||!vals.length)return '';var max=Math.max.apply(null,vals.concat([1]));var min=Math.min.apply(null,vals.concat([0]));var span=(max-min)||1;var step=w/(vals.length-1||1);var d='';for(var i=0;i<vals.length;i++){var x=i*step;var y=hh-((vals[i]-min)/span)*hh;d+=(i?'L':'M')+x.toFixed(1)+' '+y.toFixed(1)+' ';}return d;}",
  "function projKey(p){return p===null?'__null__':p;}",
  "function projDisplay(p){return p==='*'?'all projects':p==='__null__'?'unscoped':p;}",
  // scope query for state/metrics/messages
  `const glyph=${JSON.stringify(workspaceIcons)};`,
  workspaceClient,
  memoryOverviewClient,
  memoryLocalClient,
  overviewClient,
  teamSetupClient,
  autonomyScript,
  taskClient,
  composerClient,
  teamDeskScript,
  `let planKey,closePlan;
  const planPanel=document.getElementById("plan-panel"),planMenu=document.getElementById("plan-menu");
  const mobileRail=matchMedia("(max-width:820px)");
  mobileRail.addEventListener("change",()=>planNav(false));
  function planNav(open){
    const rail=document.getElementById("cockpit-sidebar");
    document.body.classList.toggle("menu-open",open);
    planMenu.setAttribute("aria-expanded",String(open));
    for(const panel of document.querySelectorAll(".shell > main"))panel.inert=open;
    if(open)rail.querySelector(".active")?.focus();
    else if(mobileRail.matches&&rail.contains(document.activeElement))planMenu.focus();
  }
  planMenu.onclick=()=>planNav(!document.body.classList.contains("menu-open"));
  document.addEventListener("keydown",e=>{if(e.key==="Escape")planNav(false)});
  document.addEventListener("click",e=>{if(e.target!==planMenu&&!e.target.closest("#cockpit-sidebar,#plan-menu"))planNav(false)});
  function syncPlan(){
    const jobs=ui.sel.view==="jobs";
    const active=ui.sel.view==="plans"||jobs;
    const key=active?location.hash:null;
    if(planKey===key)return active;
    planKey=key;
    planNav(false);
    if(closePlan)closePlan();
    closePlan=null;
    planPanel.hidden=!active;
    planPanel.setAttribute("aria-label",jobs?"Memory proposals":"Live plans");
    document.body.classList.toggle("plan-mode",active);
    if(jobs){
      closePlan=mountMemoryJobs(planPanel,{params:qScope(),endpoint:"/memory-jobs"});
      return true;
    }
    if(active){
      const params=qScope(),hash=new URLSearchParams(location.hash.slice(1));
      if(params.get("project")==="*")params.delete("project");
      for(const k of ["plan_key","repo_id"])if(hash.has(k))params.set(k,hash.get(k));
      closePlan=mountLivePlans(planPanel,{params,approval:"/approved-plans",endpoint:"/api/plans",navigate:openPlan});
    }
    return active;
  }
  function openPlan(params){
    const hash=new URLSearchParams({v:"plans",p:params.get("project")||"*"});
    if(params.has("team"))hash.set("t",params.get("team"));
    for(const k of ["plan_key","repo_id"])if(params.has(k))hash.set(k,params.get(k));
    location.hash=hash;
  }`,
  "function activeTasksForAgent(name){return (ui.state.tasks||[]).filter(function(t){return t.claimed_by===name&&['claimed','working','blocked'].indexOf(t.state)>=0;});}",
  "function deleteMember(name){var active=activeTasksForAgent(name);var msg='Remove '+name+' from the live roster?\\n\\nHistory is preserved.'+(active.length?'\\n\\nActive tasks: '+active.map(function(t){return '#'+t.id;}).join(', '):'');if(!confirm(msg))return;postApi('/api/remove-agent',{name:name}).then(function(r){if(r.error&&r.error.code==='AGENT_HAS_ACTIVE_TASKS'){if(confirm(r.error.message+'\\n\\nRelease these tasks back to open and remove the member?'))return postApi('/api/remove-agent',{name:name,release_tasks:true});return r;}return r;}).then(function(r){if(!r)return;if(r.error){alert(r.error.code+': '+r.error.message);return;}tick();});}",
  "function deleteCurrentTeam(){if(!ui.sel.team||ui.sel.team==='__null__')return;var team=ui.sel.team,project=ui.sel.project;var active=(ui.state.tasks||[]).filter(function(t){return t.team===team&&['claimed','working','blocked'].indexOf(t.state)>=0;});var msg='Delete team #'+team+' from live boards?\\n\\nMembers are removed and history is preserved without the team label.'+(active.length?'\\n\\nActive tasks: '+active.map(function(t){return '#'+t.id;}).join(', '):'');if(!confirm(msg))return;postApi('/api/delete-team',{team:team,project:project==='__null__'?undefined:project}).then(function(r){if(!r||team!==ui.sel.team||project!==ui.sel.project)return;if(r.error&&r.error.code==='TEAM_HAS_ACTIVE_TASKS'){if(confirm(r.error.message+'\\n\\nRelease these tasks back to open and delete the team?'))return postApi('/api/delete-team',{team:team,project:project==='__null__'?undefined:project,release_tasks:true});return r;}return r;}).then(function(r){if(!r)return;if(!r||team!==ui.sel.team||project!==ui.sel.project)return;if(r.error){alert(r.error.code+': '+r.error.message);return;}pickTeam(project,null);});}",
  "window.deleteMember=deleteMember;window.deleteCurrentTeam=deleteCurrentTeam;",
  // main view dispatch
  "function renderMain(){var v=ui.sel.view;var context=['knowledge','decisions','questions','git'].includes(v);document.body.classList.toggle('context-view',context);if(context)return renderContextView();contextUi.request++;contextUi.key=null;if(v==='overview')return renderOverview();if(v==='chat')return renderChat();var BODY=document.getElementById('mainBody');var top=BODY.scrollTop;var lefts=[];BODY.querySelectorAll('.board').forEach(function(b){lefts.push(b.scrollLeft);});var cols=[];BODY.querySelectorAll('.bcol .bbody').forEach(function(b){cols.push(b.scrollTop);});if(v==='kanban')renderKanban();else if(v==='activity')renderActivity();else if(v==='people'){renderPeople();mountPeerControls()}else renderAttention();BODY.scrollTop=top;BODY.querySelectorAll('.board').forEach(function(b,i){if(lefts[i]!=null)b.scrollLeft=lefts[i];});BODY.querySelectorAll('.bcol .bbody').forEach(function(b,i){if(cols[i]!=null)b.scrollTop=cols[i];});}",
  // chat (bubbles)
  String.raw`function visibleConversation(m){
    return !ui.hideTaskMsgs||m.assignment_notice!==true;
  }`,
  "function dayLabel(ms){var d=new Date(ms),t=new Date();return d.toDateString()===t.toDateString()?'Today':d.toLocaleDateString([], {month:'short',day:'numeric'});}",
  "function renderChat(mode){var HEAD=document.getElementById('mainHead'),BODY=document.getElementById('mainBody'),FOOT=document.getElementById('mainFoot');",
  // Team management lives in the Agents view, away from the message stream.
  "  var msgs=ui.chat.msgs,prevH=BODY.scrollHeight,prevTop=BODY.scrollTop;",
  "  var answered={};for(var a=0;a<msgs.length;a++){if(msgs[a].reply_to!=null)answered[msgs[a].reply_to]=1;}",
  "  var byId={};for(var b=0;b<msgs.length;b++){byId[msgs[b].id]=msgs[b];}",
  "  var taskByThread={};(ui.state&&ui.state.tasks||[]).forEach(function(t){if(t.thread_id)taskByThread[t.thread_id]=t.id;});",
  "  var shown=msgs.filter(visibleConversation);var hiddenCount=msgs.length-shown.length;",
  "  var toggle='<button class=\"chip-toggle '+(ui.hideTaskMsgs?'on':'')+'\" aria-pressed=\"'+ui.hideTaskMsgs+'\" aria-label=\"Hide task updates\" onclick=\"toggleTaskMsgs()\">'+(ui.hideTaskMsgs?'Task updates hidden ('+hiddenCount+')':'Hide task updates')+'</button>';",
  `  if(localComposer.v2()){
       shown=shown.filter(localComposer.matches);
       const bar=localComposer.conversationBar(toggle);
       if(HEAD.dataset.chatBar!==bar||!HEAD.querySelector('.v2c-bar')){
         const focused=HEAD.contains(document.activeElement);
         HEAD.innerHTML=bar;HEAD.dataset.chatBar=bar;
         if(focused)HEAD.querySelector('.chip-toggle').focus();
       }
     }else HEAD.innerHTML='<div class="ttl">Conversations</div><div class="meta">'+toggle+'</div>';`,
  "  var html='';if(ui.chat.hasMore)html+='<div class=\"loadmore\"><button onclick=\"loadEarlier()\">↑ Load earlier</button></div>';",
  "  if(!shown.length)html+='<div class=\"empty\">'+(localComposer.direct()?'No direct messages with @'+esc(localComposer.direct())+' in the loaded history.':hiddenCount?'Only task notifications here ('+hiddenCount+' hidden).':'No messages in this scope yet.')+'</div>';",
  `  var lastDay=null;
    shown.forEach(function(m){
      const q=m.reply_to!=null?byId[m.reply_to]:null;
      var day=dayLabel(m.created_at);
      if(day!==lastDay){html+='<div class="daydiv">'+day+'</div>';lastDay=day;}
      html+='<div class="grp">'+agentBadge(m.from_agent==='human:local-ui'?'You':m.from_agent)+'<div class="col"><div class="head"><span class="nm">'+esc(m.from_agent==='human:local-ui'?'You':m.from_agent)+'</span><span class="recipient">to '+esc(m.to_agent)+'</span><time class="tm" title="Message #'+m.id+'">'+fmtTime(m.created_at)+'</time></div>';
  `,
  "    var tcontent=(m.content_preview||'');var tidm=/task #(\\d+)/i.exec(tcontent);var tnotify=TASK_VERB_RE.test(tcontent)||TASK_STATE_RE.test(tcontent);var isTask=!m.work_preview&&(m.kind!=='ask'&&m.kind!=='reply')&&tnotify&&(tidm!=null||taskByThread[m.thread_id]!=null);var taskId=tidm?Number(tidm[1]):taskByThread[m.thread_id];var kc=m.kind==='ask'?'ask':m.kind==='reply'?'reply':(isTask?'task':'msg');html+='<div class=\"bub '+kc+'\">';",
  "    if(q)html+='<div class=\"quote\">↩ replying to <b>'+esc(q.from_agent==='human:local-ui'?'You':q.from_agent)+'</b>: '+esc(q.content_preview.slice(0,64))+'…</div>';",
  "    var expanded=ui.chat.expanded[m.id];html+='<div class=\"bub-text\">'+localComposer.format(expanded&&ui.chat.full[m.id]!=null?ui.chat.full[m.id]:m.content_preview)+'</div>';",
  `    html+=workPreviewHtml(m);
      if(m.truncated&&!m.work_preview)html+='<button class="collapsed" onclick="expandMsg('+m.id+')">'+(expanded?'Show less':'Show full message')+'</button>';
      if(m.kind==='ask')html+='<span class="kpill '+(answered[m.id]?'done':'await')+'">'+(answered[m.id]?'Answered':'Awaiting reply')+'</span>';
      if(isTask)html+='<button class="task-chip" onclick="openTask('+taskId+')">Task #'+taskId+'</button>';
      if(m.has_replies)html+='<button class="replies-link" onclick="openThread('+m.id+')">'+m.replies_count+' '+(m.replies_count===1?'reply':'replies')+' · View thread</button>';
      else if(localComposer.v2()&&Number.isSafeInteger(m.reply_to))html+='<button class="replies-link" onclick="openThread('+m.reply_to+')">View parent thread</button>';
      html+='</div>'+chatExtras(m)+'</div></div>';
    });`,
  "  BODY.innerHTML=html;if(mode==='earlier'){BODY.scrollTop=BODY.scrollHeight-prevH+prevTop;}else if(mode==='reset'||ui.chat.atBottom!==false){BODY.scrollTop=BODY.scrollHeight;ui.chat.atBottom=true;}else{BODY.scrollTop=prevTop;}",
  "  mountComposer();}",
  "function toggleTaskMsgs(){ui.hideTaskMsgs=!ui.hideTaskMsgs;renderChat();}window.toggleTaskMsgs=toggleTaskMsgs;",
  // kanban (canonical mutually exclusive column classifier matching src/core/workflow.ts)
  "function normPhase(p){return p?String(p).trim().toLowerCase().replace(/[\\s-]+/g,'_'):'';}",
  "function kanbanColumn(t){if(t.state==='failed')return 'Failed';if(t.state==='canceled')return 'Canceled';if(t.state==='completed')return 'Done';if(t.state==='backlog')return 'Backlog';if(t.state==='open')return 'Todo';if(t.state==='claimed')return 'Assigned';if(t.state==='blocked')return 'Blocked';var p=normPhase(t.phase);if((t.review_required&&t.review_state==='pending')||p==='review'||p==='reviewing'||p==='waiting_review')return 'Review';if(p==='testing'||p==='test'||p==='qa'||p==='verification'||p==='verify')return 'Testing';return 'Doing';}",
  "function copyPromptText(text,btn){function done(){if(!btn)return;var prev=btn.textContent;btn.textContent='Copied ✓';btn.classList.add('copied');setTimeout(function(){btn.textContent=prev;btn.classList.remove('copied');},1600);}if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(text).then(done).catch(function(){fallbackCopy(text,done);});}else{fallbackCopy(text,done);}}",
  "function fallbackCopy(text,done){var ta=document.createElement('textarea');ta.value=text;ta.style.position='fixed';ta.style.opacity='0';document.body.appendChild(ta);ta.select();try{document.execCommand('copy');}catch(_){}document.body.removeChild(ta);done();}",
  "function copyBoardPrompt(btn){var proj=ui.sel.project&&ui.sel.project!=='*'?ui.sel.project:null;var team=ui.sel.team&&ui.sel.team!=='__null__'?ui.sel.team:null;var scope=(proj?'project \"'+proj+'\"':'all projects')+(team?' / team \"'+team+'\"':'');var text='Connect to agent-bus as a PM/coordinator for '+scope+'.\\n1. Register your session identity and read session_brief + project_board.\\n2. Triage Backlog/Todo tasks (ensure clear milestones, expected_output, and edit_scope).\\n3. Move tasks cleanly across Kanban: backlog -> open (Todo) -> claimed (Assigned) -> working (Doing) -> phase=\"testing\" + record_test_result -> phase=\"review\" / submit_review -> completed (Done).\\n4. Summarize blockers, pending reviews, and next assignments.';copyPromptText(text,btn);}window.copyBoardPrompt=copyBoardPrompt;",
  "function copyTaskPrompt(btn){var t=ui._currentTask;if(!t)return;var col=kanbanColumn(t);var isRev=col==='Review';var scope=(t.project?'project \"'+t.project+'\"':'current project')+(t.team?' / team \"'+t.team+'\"':'');var lines=['Connect to agent-bus for '+scope+' and '+(isRev?'review':'work on')+' task #'+t.id+': \"'+t.title+'\".','Current Kanban column: '+col+' (state='+t.state+(t.phase?', phase='+t.phase:'')+').'];if(t.edit_scope&&t.edit_scope.length)lines.push('Edit scope: '+t.edit_scope.join(', '));if(t.brief)lines.push(isRev?'Read user_request in the task brief first. Judge whether the result gives the user what they asked for and set solves_request.':'Read the task brief first. Send acknowledge_task with understanding before working, and ask if something important is unclear. Finish with done_check proof for each done_when item.');if(isRev){lines.push('1. Register your reviewer identity (separate from holder) and inspect task_result(task_id='+t.id+').','2. Verify diff, test evidence, and expected_output.','3. Call submit_review(task_id='+t.id+', approved=true|false, notes=...) and notify the holder.');}else{lines.push('1. Register your session identity, inspect get_task(task_id='+t.id+'), and check decisions/memories.','2. Call claim_task(task_id='+t.id+') if unclaimed, then update_task(task_id='+t.id+', state=\"working\") when starting edits.','3. Run checks, call update_task(phase=\"testing\") + record_test_result, then '+(t.review_required?'set phase=\"review\" and request independent submit_review before completing.':'call update_task(state=\"completed\", result=...) when verified.'));}copyPromptText(lines.join('\\n'),btn);}window.copyTaskPrompt=copyTaskPrompt;",
  "function taskTimingFlags(t){var ts=Date.now();var od=t.deadline_at!=null&&t.deadline_at<ts&&['open','claimed','working','blocked'].indexOf(t.state)>=0;var cd=t.checkin_at!=null&&t.checkin_at<ts&&['claimed','working','blocked'].indexOf(t.state)>=0;return {overdue:od,checkin:cd};}",
  taskBoardScript,
  `function tcard(t){
    const owner=t.claimed_by||t.pending_assignee, timing=taskTimingFlags(t);
    const flags=(timing.overdue?'<span class="flag overdue">Overdue</span>':'')+
      (timing.checkin?'<span class="flag checkin">Check-in</span>':'')+
      (t.stale?'<span class="flag stale">Stale</span>':'');
    return '<button class="tcard" onclick="openTask('+t.id+')"><span class="tid">#'+t.id+'</span>'+
      '<span class="ttitle">'+esc(t.title)+'</span><span class="trow"><span class="owner">'+
      (owner?agentBadge(owner)+esc(owner)+(t.claimed_by?'':' (pending)'):'Unassigned')+'</span></span><span class="trow">'+
      [!ui.sel.team&&t.team?'#'+t.team:null,t.phase,ui.taskGroup==='milestone'?null:t.milestone].filter(Boolean).map(v=>'<span class="mtag">'+esc(v.replaceAll('_',' '))+'</span>').join('')+flags+'</span></button>';
  }`,
  "var KANBAN_LANES=[['backlog','Backlog'],['todo','Todo'],['accepted','Assigned'],['doing','Doing'],['testing','Testing'],['review','Review'],['blocked','Blocked'],['done','Done'],['blocked','Failed'],['canceled','Canceled']];",
  `function toggleBoard(mode){
    ui.boardMode=mode;
    ui._kanbanSig=null;
    renderKanban();
    document.querySelector('.board-modes [aria-pressed=true]').focus();
  }
  function kboard(tasks,mode,queue,grouped){
    return '<div class="board '+mode+'">'+KANBAN_LANES.map(function(l){
      const cards=tasks.filter(t=>kanbanColumn(t)===l[1]);
      if(!cards.length&&(grouped||!defaultLane(l[1],queue)))return '';
      const name=queue==='ready'?'Ready':l[1]==='Todo'?'To do':l[1];
      const add=!grouped&&(['Todo','Backlog'].includes(l[1])||(l[1]==='Assigned'&&ui.sel.team&&taskCandidates(ui.sel.project,ui.sel.team).length))?
        '<button class="lane-add" aria-label="Add task to '+name+'" title="Add task to '+name+'" data-add-lane="'+l[1]+'" onclick="editWork(null,null,this.dataset.addLane)">'+glyph.plus+'</button>':'';
      return '<section class="bcol '+l[0]+'"><h3 class="bhead"><span class="bname"><span class="bdot"></span>'+name+'</span><span class="bcount">'+cards.length+'</span>'+add+'</h3><div class="bbody">'+
        (cards.length?cards.map(tcard).join(''):'<div class="bempty">'+(queue==='ready'?'No ready tasks.':queue==='backlog'?'Backlog is empty.':queue==='completed'?'No completed tasks.':'No tasks')+'</div>')+'</div></section>';
    }).join('')+'</div>';
  }
  function renderKanban(){
    const queue=ui.taskQueue||'active';
    const tasks=tasksInQueue(ui.state.tasks,queue), mode=ui.boardMode||(matchMedia('(max-width:700px)').matches?'list':'columns');
    const group=ui.taskGroup||'status';
    const sig=JSON.stringify([chatKey(),mode,queue,group,Math.floor(Date.now()/60000),ui.state.agents.map(a=>[a.name,a.project,a.area,a.team,a.paused,a.capabilities]),ui.state.tasks.map(t=>[t.id,t.updated_at,t.stale,t.state,t.review_state,t.ready,t.claimed_by,t.pending_assignee])]);
    if(ui._kanbanSig===sig)return;
    ui._kanbanSig=sig;
    const modes=[['columns','Board','columns-3'],['list','List','list-checks']];
    if(window.BusUI)modes.push(['table','Table','table']);
    const switcher=modes.map(([value,label,icon])=>'<button aria-pressed="'+(mode===value)+'" title="'+label+'" aria-label="'+label+'" onclick="toggleBoard(this.value)" value="'+value+'">'+glyph[icon]+'</button>').join('');
    byId('mainHead').innerHTML='<h2>Task board</h2><div class="board-tools"><button class="primary" data-new-lane="'+(queue==='backlog'?'Backlog':'Todo')+'" onclick="editWork(null,null,this.dataset.newLane)">New task</button><div class="board-modes">'+switcher+'</div></div>';
    const body=byId('mainBody');
    if(!byId('task-results')){
      body.innerHTML=${JSON.stringify(taskToolbar)}+'<div id="task-feedback" role="status"></div><div id="task-results"></div>';
      body.querySelectorAll('[data-task-queue]').forEach(button=>button.onclick=()=>{
        ui.taskQueue=button.dataset.taskQueue;
        byId('task-feedback').textContent='';
        body.scrollTop=0;
        renderKanban();
      });
      byId('task-group').onchange=e=>{ui.taskGroup=e.target.value;renderKanban()};
    }
    byId('task-group').value=group;
    byId('task-group').closest('label').hidden=mode==='table';
    updateQueues(ui.state.tasks,queue);
    const host=byId('task-results');
    if(mode==='table'){
      if(!byId('task-table'))host.innerHTML='<div id="task-table"></div>';
      BusUI.table(byId('task-table'),{scope:chatKey()+':'+queue,tasks,onOpen:openTask,onAction:quickTask});
    }else{
      window.BusUI?.clear(byId('task-table'));
      const choices=[...host.querySelectorAll('[data-direct-task] select')].map(el=>[el.form.dataset.directTask,el.value,el===document.activeElement]);
      const offsets=[...host.querySelectorAll('.board')].map(b=>b.scrollLeft);
      host.innerHTML=taskSections(tasks,group).map(([key,items])=>
        (key?'<div class="mile-h">'+esc(key)+' <span class="mc">'+items.length+'</span></div>':'')+kboard(items,mode,queue,!!key)).join('');
      if(host.dataset.queue===queue)host.querySelectorAll('.board').forEach((b,i)=>b.scrollLeft=offsets[i]||0);
      for(const [id,value,active] of choices){
        const select=host.querySelector('[data-direct-task="'+id+'"] select');
        if(!select)continue;
        if([...select.options].some(o=>o.value===value))select.value=value;
        if(active)select.focus({preventScroll:true});
      }
      host.dataset.queue=queue;
    }
    byId('mainFoot').innerHTML='<span class="count">'+tasks.length+(tasks.length===1?' task':' tasks')+'</span><button class="promptbtn" onclick="copyBoardPrompt(this)">Copy coordinator prompt</button>';
  }`,
  // activity
  `function renderActivity(){
    const head=byId('mainHead'),body=byId('mainBody'),items=(ui.state.activity||[]).slice().reverse();
    const expanded=new Set([...body.querySelectorAll('.activity-feed details[open]')].map(d=>d.closest('li').id));
    const active=document.activeElement, event=active.closest('.activity-feed li');
    head.innerHTML='<div class="view-head"><h2>Activity</h2><span class="vsub">Newest first</span></div>';
    body.innerHTML=items.length?'<ol class="tlfeed activity-feed" aria-label="Recent events">'+items.map(it=>{
      const id='event-'+it.source+'-'+it.id, date=new Date(it.at);
      const record=it.message||it.event||it.test_result||it.decision||it.memory;
      const scope=[ui.sel.project==='*'&&(record?.project||'Unscoped'),!ui.sel.team&&(record?.team||'No team')].filter(Boolean);
      const label=it.source.replaceAll('_',' '), summary=it.summary;
      const content=summary.length>360?esc(summary.slice(0,240))+'…<details '+(expanded.has(id)?'open':'')+
        '><summary>Full '+esc(label)+' #'+it.id+'</summary><p>'+esc(summary)+'</p></details>':esc(summary);
      return '<li class="tlitem" id="'+esc(id)+'"><span aria-hidden="true" class="td '+esc(it.source)+'"></span><div>'+
        '<div class="tx"><span class="src">'+esc(label)+'</span>'+content+'</div>'+workPreviewHtml(it.message)+
        '<div class="tts"><time datetime="'+date.toISOString()+'">'+date.toLocaleDateString()+' · '+fmtTime(it.at)+'</time>'+
        (scope.length?' · '+esc(scope.join(' / ')):'')+'</div></div></li>';
    }).join('')+'</ol>':'<p class="empty">No activity yet.</p>';
    window.BusUI?.timeline(body.querySelector('.activity-feed'),chatKey(),items.map(it=>{
      const row=it.event||it.test_result||it.message||it.decision||it.memory;
      const entry={type:it.source,at:it.at,author:row?.by_agent||row?.from_agent};
      if(row?.task_id)return {...entry,link:'Task #'+row.task_id,open:()=>openTask(row.task_id)};
      if(it.message)return {...entry,link:'Conversation',open:()=>openThread(it.message.id)};
      if(it.decision||it.memory)return {...entry,link:'Project memory',open:()=>overviewTarget('memory',row)};
      return entry;
    }));
    byId('mainFoot').innerHTML='<span class="count">'+items.length+(items.length===1?' event':' events')+'</span><span class="readonly">Read-only</span>';
    if(event)byId(event.id)?.querySelector(active.localName)?.focus({preventScroll:true});
  }`,
  // people
  "var PORDER=['Blocked','Waiting review','Working','Idle','Stale / away','Sleeping'];",
  "function pbucket(a){if(a.presence==='paused')return 'Sleeping';if(a.presence==='stale')return a.status==='sleeping'?'Sleeping':'Stale / away';if(a.status==='blocked')return 'Blocked';if(a.status==='waiting_review')return 'Waiting review';if(a.status==='sleeping')return 'Sleeping';if(a.status==='working')return 'Working';return 'Idle';}",
  `const inspectorEnabled=()=>document.documentElement.dataset.busV2==='true';
  function agentLabel(value){
    return ({waiting_review:'Awaiting review',stale:'Away',claimed:'Assigned'})[value]||
      value.replaceAll('_',' ').replace(/^./,letter=>letter.toUpperCase());
  }
  function directoryFilters(body,agents){
    const bar=document.createElement('div');
    bar.className='agent-filters';
    bar.innerHTML='<input type="search" placeholder="Search by name, team or role" aria-label="Find an agent">'+
      '<select aria-label="Filter agents"><option value="">All agents</option><option value="online">Online</option>'+
      '<option value="listening">Listening</option><option value="working">Working</option><option value="blocked">Blocked</option>'+
      '<option value="paused">Paused</option><option value="stale">Away</option></select><output></output>';
    const search=bar.querySelector('input'),state=bar.querySelector('select');
    bar.oninput=()=>{
      const query=search.value.trim().toLowerCase();
      const visible=new Set(agents.filter(a=>
        (!state.value||(state.value==='listening'?a.listening:[a.presence,a.status].includes(state.value)))&&
        [a.name,a.team,a.project,a.area,a.role].some(s=>s?.toLowerCase().includes(query))).map(a=>a.name));
      body.querySelectorAll('.person').forEach(row=>row.hidden=!visible.has(row.dataset.agent));
      body.querySelectorAll('.pgroup').forEach(group=>{
        const count=group.querySelectorAll('.person:not([hidden])').length;
        group.hidden=!count;group.querySelector('h3 span').textContent=count;
      });
      if(byId('local-inspector')&&!visible.has(byId('local-inspector').agentName))closeAgentInspector(false);
      bar.querySelector('output').textContent=visible.size?visible.size+' of '+agents.length:'No matches';
    };
    return bar;
  }
  function inspectorButton(name){
    return [...byId('mainBody').querySelectorAll('.person[data-agent]')].find(row=>row.dataset.agent===name)?.querySelector('button.pn');
  }
  function closeAgentInspector(focus){
    const panel=byId('local-inspector');
    if(!panel)return;
    const button=inspectorButton(panel.agentName);
    panel.remove();
    button?.setAttribute('aria-expanded','false');
    button?.removeAttribute('aria-controls');
    if(focus)button?.focus();
  }
  function inspectAgent(a,focus){
    const button=inspectorButton(a.name);
    if(!button)return;
    const sameScope=r=>['project','team','area'].every(k=>r[k]===a[k]);
    const tasks=ui.state.tasks.filter(t=>t.claimed_by===a.name&&sameScope(t));
    const notes=ui.state.memories.filter(m=>m.pinned&&sameScope(m)&&(m.agent===null||m.agent===a.name));
    const stamp=value=>Number.isSafeInteger(value)&&value>0?new Date(value).toLocaleString():'Not recorded';
    const sent=ui.state.messages.filter(m=>m.from_agent===a.name&&sameScope(m));
    const receiving=a.paused?'Paused':a.listening&&a.listening_until>Date.now()?'Listening':'Not listening';
    const facts=[['Work',agentLabel(a.status)],['Activity',agentLabel(a.presence)],['Receiving',receiving],
      ['Last check-in',stamp(a.last_seen)],['Last message shown',stamp(Math.max(0,...sent.map(m=>m.created_at)))],
      ['Listener expiry',stamp(a.listening_until)],['Connection','Local bus'],['Runtime location','Unknown'],
      ['Skills',a.capabilities.join(', ')||'Not reported'],['Agent Bus version',a.bus_version||'Unknown']];
    const rows=items=>'<dl>'+items.map(([key,value])=>'<div><dt>'+key+'</dt><dd>'+esc(value)+'</dd></div>').join('')+'</dl>';
    const saved=a.project&&receiverVisible(a)?receiverSaved(receiverScope(a)):null;
    facts.push(['Last test in this tab',saved?.check_id?'Check #'+saved.check_id+' (historical)':'No recorded test']);
    const panel=document.createElement('section');
    panel.id='local-inspector';panel.agentName=a.name;panel.identity=receiverIdentity(a);
    panel.setAttribute('aria-labelledby','inspector-name');
    panel.innerHTML='<header><div><small>'+esc([a.project||'No project',a.team||'No team',a.area||'No area'].join(' / '))+
      '</small><h3 id="inspector-name" tabindex="-1">'+esc(a.name)+'</h3></div><button type="button" aria-label="Close agent details" title="Close agent details">'+glyph.x+'</button></header>'+
      rows(facts.slice(0,4))+'<details><summary>Connection and skills</summary>'+rows(facts.slice(4))+'</details>'+
      '<h4>Assigned work</h4>'+(tasks.map(t=>'<button type="button" class="inspector-task" data-task-id="'+esc(t.id)+'"><span>#'+esc(t.id)+' '+esc(t.title)+
      '</span><small>'+esc(agentLabel(t.state))+'</small>'+glyph['chevron-right']+'</button>').join('')||'<p>No recent assignments.</p>')+
      '<h4>Pinned notes</h4>'+(notes.map(m=>'<p><small>'+esc(m.kind)+' / '+esc(m.agent||'Shared')+' / '+stamp(m.updated_at)+'</small>'+esc(m.content)+'</p>').join('')||
      '<p>No pinned notes to show.</p>');
    if(focus)panel.classList.add('agent-opening');
    panel.querySelector('header button').onclick=()=>closeAgentInspector(true);
    panel.querySelectorAll('[data-task-id]').forEach(link=>link.onclick=()=>openTask(Number(link.dataset.taskId)));
    panel.onkeydown=e=>{if(e.key==='Escape'){e.stopPropagation();closeAgentInspector(true)}};
    closeAgentInspector(false);
    button.closest('.person').after(panel);
    button.setAttribute('aria-expanded','true');button.setAttribute('aria-controls',panel.id);
    if(focus)panel.querySelector('h3').focus();
  }
  window.openAgentInspector=name=>{
    if(!inspectorEnabled()||typeof name!=='string'||!name)return false;
    if(ui.sel.view!=='people')setView('people');
    if(!ui.state){
      // The loading node is discarded on navigation, including a change of team.
      const loading=byId('mainBody').querySelector(':scope > [role=status]');
      if(!loading)return false;
      loading.inspectName=name;
      return true;
    }
    const a=ui.state.agents.find(item=>item.name===name);
    if(!a)return false;
    if(inspectorButton(name)?.closest('.person').hidden){
      const bar=byId('mainBody').querySelector('.agent-filters');
      bar.querySelector('input').value=bar.querySelector('select').value='';bar.oninput();
    }
    inspectAgent(a,true);
    return true;
  };
  new MutationObserver(()=>{
    if(ui.sel.view==='people'&&ui.state){renderPeople();mountPeerControls();receiverCheckSync()}
  }).observe(document.documentElement,{attributes:true,attributeFilter:['data-bus-v2']});
  function renderPeople(){
    const head=byId('mainHead'),body=byId('mainBody'),agents=ui.state.agents||[];
    const active=document.activeElement;
    const v2=inspectorEnabled(),previous=byId('local-inspector'),requested=body.firstElementChild?.inspectName;
    const oldBar=body.querySelector('.agent-filters');
    // Mention, team and receiver controls are appended synchronously after this render.
    if(active.matches('.roster-actions button,.people .pacts button')){
      const name=active.closest('.person')?.dataset.agent;
      queueMicrotask(()=>{
        if(document.activeElement!==document.body||ui.sel.view!=='people')return;
        const buttons=document.querySelectorAll('.roster-actions button,.people .pacts button');
        const next=[...buttons].find(b=>b.closest('.person')?.dataset.agent===name&&b.textContent===active.textContent);
        (next||head.querySelector('h2'))?.focus();
      });
    }
    const {project,team}=ui.sel;
    const exact=value=>value&&value!=='*'&&value!=='__null__';
    const teamAction=exact(project)&&exact(team)?'<button class="dangerbtn" onclick="deleteCurrentTeam()" aria-label="Delete team '+esc(team)+'">Delete team</button>':'';
    const online=agents.filter(a=>a.presence==='online').length;
    head.innerHTML='<div class="view-head"><h2 tabindex="-1">Agents <span class="vsub">'+online+' online</span></h2><div class="roster-actions">'+teamAction+'</div></div>';
    const groups=Map.groupBy(agents,pbucket);
    body.innerHTML=agents.length?'<div class="people">'+PORDER.filter(g=>groups.has(g)).map(g=>{
      const members=groups.get(g);
      const heading=v2?({'Waiting review':'Awaiting review','Stale / away':'Away',Sleeping:'Paused or sleeping'}[g]||g):g;
      return '<section class="pgroup"><h3>'+heading+' <span>'+members.length+'</span></h3>'+members.map(a=>{
        const stale=a.presence==='stale'||a.presence==='paused';
        const seen=a.age_s<60?a.age_s+'s':a.age_s<3600?Math.round(a.age_s/60)+'m':Math.round(a.age_s/3600)+'h';
        const meta=v2?[project==='*'&&a.project,a.team&&'#'+a.team,a.area,a.role,'Seen '+seen+' ago'].filter(Boolean):
          [project==='*'&&(a.project||'Unscoped'),a.team?'#'+a.team:'No team',a.role,capGroups(a.capabilities||[]),
          a.bus_version&&'Bus '+a.bus_version,'Seen '+seen+' ago',a.active_task_id&&'Task #'+a.active_task_id].filter(Boolean);
        const version=a.bus_version&&ui.state.version&&a.bus_version!==ui.state.version?
          ' · <span class="vwarn">Version differs from dashboard ('+esc(ui.state.version)+')</span>':'';
        const listening=a.listening?'<span class="ps listening"><i></i>Listening</span>':'';
        return '<div class="person" role="group" aria-label="'+esc(a.name)+'" data-agent="'+esc(a.name)+'">'+
          '<span aria-hidden="true">'+agentBadge(a.name)+'</span><div>'+
          (v2?'<button type="button" class="pn" aria-expanded="false" title="Inspect agent">'+esc(a.name)+glyph['chevron-right']+'</button>':'<div class="pn">'+esc(a.name)+'</div>')+
          '<div class="pm">'+esc(meta.join(' · '))+version+'</div></div><div class="pacts">'+listening+
          '<span class="ps '+(stale?'muted':esc(a.status))+'">'+(v2?esc(agentLabel(stale?a.presence:a.status)):esc(a.status.replaceAll('_',' '))+(stale?' · '+esc(a.presence):''))+'</span>'+
          '<button class="dangerbtn" aria-label="Remove '+esc(a.name)+'">Remove</button></div></div>';
      }).join('')+'</section>';
    }).join('')+'</div>':v2?'<p class="empty">No agents here yet.</p>':'<p class="empty">No agents in this scope.</p>';
    body.querySelectorAll('.person .dangerbtn').forEach(b=>b.onclick=()=>deleteMember(b.closest('.person').dataset.agent));
    byId('mainFoot').innerHTML='<span class="count">'+agents.length+(agents.length===1?' agent':' agents')+'</span>';
    if(!v2)return;
    if(agents.length){
      const bar=directoryFilters(body,agents);
      body.prepend(bar);
      if(oldBar)for(const field of oldBar.querySelectorAll('input,select')){
        const next=bar.querySelector(field.localName);
        next.value=field.value;
        if(field===active){
          next.focus({preventScroll:true});
          if(field.localName==='input')next.setSelectionRange(field.selectionStart,field.selectionEnd);
        }
      }
      bar.oninput();
    }
    body.querySelectorAll('.person button.pn').forEach(button=>{
      const name=button.closest('.person').dataset.agent;
      button.onclick=()=>button.getAttribute('aria-expanded')==='true'?closeAgentInspector(false):window.openAgentInspector(name);
      if(active.matches('button.pn')&&name===active.closest('.person')?.dataset.agent)button.focus({preventScroll:true});
    });
    const target=agents.find(a=>requested?a.name===requested:previous&&a.name===previous.agentName&&receiverIdentity(a)===previous.identity);
    if(requested&&!target){
      const note=document.createElement('p');note.setAttribute('role','status');note.textContent='Agent no longer in this scope.';
      body.prepend(note);head.querySelector('h2').focus();
    }
    if(!target||inspectorButton(target.name)?.closest('.person').hidden)return;
    inspectAgent(target,false);
    const panel=byId('local-inspector');
    if(previous?.querySelector('details[open]'))panel.querySelector('details').open=true;
    if(requested)queueMicrotask(()=>panel.querySelector('h3').focus());
    else if(previous?.contains(active)){
      const next=active.dataset.taskId?[...panel.querySelectorAll('[data-task-id]')].find(link=>link.dataset.taskId===active.dataset.taskId):
        active.matches('button')?panel.querySelector('header button'):active.matches('summary')?panel.querySelector('summary'):null;
      (next||panel.querySelector('h3')).focus({preventScroll:true});
    }
  }`,
  // attention
  "function attnRows(b){var rows=[];b.blocked_tasks.forEach(function(t){rows.push({sev:'blocked',label:'BLOCKED',id:t.id,title:t.title,note:t.blocked_reason||'no reason recorded',at:t.updated_at});});(b.overdue_tasks||[]).forEach(function(t){rows.push({sev:'blocked',label:'OVERDUE',id:t.id,title:t.title,note:'deadline passed',at:t.deadline_at||t.updated_at});});(b.checkin_due_tasks||[]).forEach(function(t){rows.push({sev:'ack',label:'CHECK-IN',id:t.id,title:t.title,note:'check-in due from '+(t.claimed_by||t.pending_assignee||'?'),at:t.checkin_at||t.updated_at});});b.stale_tasks.forEach(function(t){rows.push({sev:'stale',label:'STALE',id:t.id,title:t.title,note:'holder '+(t.claimed_by||'?')+' went quiet',at:t.updated_at});});b.waiting_review.forEach(function(t){rows.push({sev:'review',label:'REVIEW',id:t.id,title:t.title,note:'needs a verifier to approve',at:t.updated_at});});b.waiting_acknowledgement.forEach(function(t){rows.push({sev:'ack',label:'ACK',id:t.id,title:t.title,note:'assigned to '+(t.pending_assignee||t.claimed_by||'?')+', not acknowledged',at:t.updated_at});});b.scope_conflicts.forEach(function(c){rows.push({sev:'conflict',label:'CONFLICT',id:c.task_id,title:c.title,note:'edit scope overlaps '+c.conflicts.map(function(x){return '#'+x.task_id;}).join(', '),at:0});});return rows;}",
  // view item clicks + boot
  "function hashParams(){return new URLSearchParams(location.hash.replace(/^#/,''));}",
  attemptDrawerScript,
  `let taskOpener=null;
  function closeDrawer(){
    drawerVersion++;
    const drawer=byId('drawer');
    drawer.classList.remove('open');
    const q=hashParams();
    if(q.has('task')){
      q.delete('task');
      history.replaceState(null,'','#'+q.toString());
    }
    if(taskOpener){
      const target=taskOpener;
      taskOpener=null;
      if(target.isConnected)target.focus({preventScroll:true});
    }
  }
  window.closeDrawer=closeDrawer;

  // Keep Tab inside the task panel, except while a nested dialog or search is active.
  document.addEventListener('keydown',event=>{
    if(event.key!=='Tab'||event.defaultPrevented)return;
    const panel=document.querySelector('#drawer.open .task-detail');
    if(!panel||document.querySelector('dialog[open],#pal.open'))return;
    const stops=Array.from(panel.querySelectorAll('button:enabled,summary,a[href],input:enabled,select:enabled,textarea:enabled,[tabindex="0"]'))
      .filter(el=>el.tabIndex>=0&&el.getClientRects().length);
    const first=stops[0],last=stops.at(-1);
    if(!panel.contains(event.target)||event.target===(event.shiftKey?first:last)){
      event.preventDefault();
      (event.shiftKey?last:first)?.focus();
    }
  });

  function showTaskPanel(id,body){
    const drawer=byId('drawer');
    drawer.classList.add('open');
    drawer.innerHTML='<div class="drawer-bd" onclick="closeDrawer()"></div>'+
      '<div class="drawer-panel task-detail" role="dialog" aria-modal="true" aria-labelledby="task-number">'+
      '<div class="dk-head"><span class="dk-id" id="task-number">Task #'+esc(id)+'</span>'+
      '<button type="button" class="dk-close" aria-label="Close task" title="Close task" onclick="closeDrawer()">'+glyph.x+'</button></div>'+
      '<div class="dk-body">'+body+'</div></div>';
    if(!document.querySelector('dialog[open],#pal.open'))drawer.querySelector('.dk-close').focus({preventScroll:true});
  }
  async function openTask(id){
    if(!Number.isSafeInteger(id)||id<1)return;
    const current=drawerTicket(),q=hashParams();
    if(!byId('drawer').classList.contains('open'))taskOpener=document.activeElement;
    q.set('task',String(id));
    history.replaceState(null,'','#'+q.toString());
    showTaskPanel(id,'<div class="empty" role="status">Loading task…</div>');
    try{
      const r=await api('/api/tasks/'+id);
      if(!current())return;
      if(r.error)throw Error(r.error.message||'Task not found.');
      if(!r.task||r.task.id!==id||!inScope(r.task))throw Error('Task not in this project or team.');
      r.messages=(r.messages||[]).filter(inScope);
      renderTaskDetail(r,current);
    }catch(e){
      if(current())showTaskPanel(id,'<div class="empty" role="alert">'+esc(e.message)+'</div>');
    }
  }
  window.openTask=openTask;

  function renderTaskDetail(d,current){
    const t=d.task,events=(d.events||[]).slice().reverse(),tests=d.test_results||[],messages=d.messages||[];
    ui._currentTask=t;
    const owner=t.claimed_by||t.pending_assignee;
    const status=kanbanColumn(t);
    const priority=t.priority===2?'Urgent':t.priority===1?'High':t.priority===0?'Normal':t.priority==null?'Unknown':'P'+t.priority;
    const fields=[
      ['Requested by',t.requested_by],['Project',t.project],['Team','#'+(t.team||'none')],['Area',t.area],
      ['State',t.state],['Mode',t.mode||'task'],['Phase',t.phase],['Milestone',t.milestone],
      ['Acknowledgment',t.ack_required?(t.acknowledged_at?'Acknowledged'+(t.acknowledged_by?' by '+t.acknowledged_by:''):'Pending'):'Not required'],
      ['Review',t.review_required?t.review_state+(t.reviewed_by?' by '+t.reviewed_by:''):'Not required'],
      ['Edit scope',(t.edit_scope||[]).join(', ')]
    ];
    function section(label,content,count){
      return '<details><summary>'+glyph['chevron-right']+label+
        (count==null?'':'<span>'+count+'</span>')+'</summary>'+content+'</details>';
    }
    let html='<section class="task-overview"><h2 class="dk-title">'+esc(t.title)+'</h2>'+
      '<div class="dk-meta"><span class="task-state" data-status="'+esc(status)+'">'+esc(status==='Todo'?'To do':status)+'</span>'+
      '<span class="task-priority" data-priority="'+esc(t.priority)+'">'+esc(priority)+' priority</span></div>'+
      '<div class="task-byline"><span>'+glyph['user-round']+(t.pending_assignee&&!t.claimed_by?'Pending':'Owner')+
      ' <strong>'+esc(owner||'Unassigned')+'</strong></span><span title="'+esc(new Date(t.updated_at).toLocaleString())+'">Updated '+ago(t.updated_at)+' ago</span></div>'+
      '<div class="task-actions">'+(owner?'':taskEditButton(t))+
      '<button type="button" class="promptbtn" onclick="copyTaskPrompt(this)" aria-live="polite">Copy agent prompt</button></div></section>';
    if(t.pull_request){
      const p=t.pull_request;
      html+='<section class="task-text"><h3>GitHub pull request</h3><a href="'+esc(p.url)+'" target="_blank" rel="noopener noreferrer">'+esc(p.url.split('/').slice(3,5).join('/')+' #'+p.url.split('/').pop())+'</a><p>Review: '+esc(p.review.toLowerCase().replaceAll('_',' '))+' · Reported by '+esc(p.reported_by)+' · '+fmtTime(p.reported_at)+'</p></section>';
    }
    if(t.stale)html+='<p class="task-warning">'+glyph['circle-alert']+
      '<span><strong>No recent agent check-in.</strong> Work may still be in progress.</span></p>';
    if(t.blocked_reason&&t.state==='blocked')html+='<p class="task-warning">'+glyph['circle-alert']+'<span>'+esc(t.blocked_reason)+'</span></p>';
    if(t.brief){
      const b=t.brief,s=t.brief_state||{},checks=(s.done_check||{}).items||[];
      const list=(label,rows)=>rows&&rows.length?'<h3>'+label+'</h3><ul>'+rows.map(r=>'<li>'+esc(r)+'</li>').join('')+'</ul>':'';
      html+='<section class="task-text task-brief"><h3>What the user asked</h3>'+
        (b.user_request?'<blockquote>'+esc(b.user_request)+'</blockquote>':'<p>No user wording recorded.</p>')+
        '<h3>Goal</h3><p>'+esc(b.goal)+'</p><h3>Done when</h3><ol>'+b.done_when.map((r,i)=>{
          const c=checks.find(x=>x.item===i+1);
          return '<li>'+esc(r)+'<small data-met="'+esc(c?c.met:'open')+'">'+(c?(c.met==='yes'?'Met: ':'Not met: ')+esc(c.proof):'Not checked yet')+'</small></li>';
        }).join('')+'</ol>'+list('Limits',b.limits)+list('Already known',b.known)+list('Not sure',b.unsure)+
        '<h3>What the owner understood</h3><p>'+(s.understanding?esc(s.understanding.text):b.small?'Small task. No confirmation needed.':
          s.needs_understanding?(t.claimed_by?'Waiting for '+esc(t.claimed_by)+' to confirm.':'No owner yet.'):'The owner wrote this request.')+'</p>'+
        (s.review?'<h3>Does it solve the request?</h3><p>'+({yes:'Yes',partly:'Partly',no:'No'})[s.review.solves_request]+', says '+esc(s.review.by)+'</p>':'')+'</section>';
    }
    for(const [label,text] of [['Description',t.description],['Result',t.result]]){
      if(text)html+='<section class="task-text"><h3>'+label+'</h3><div class="dec">'+esc(text)+'</div></section>';
    }
    html+='<div class="task-sections">'+section('Task details','<dl class="dl">'+fields.map(([label,value])=>
      '<dt>'+label+'</dt><dd>'+esc(value||'—')+'</dd>').join('')+'</dl>');
    if(tests.length)html+=section('Test results',tests.map(r=>
      '<div class="dec task-test"><strong data-result="'+esc(r.status)+'">'+esc(r.status)+'</strong> '+
      esc(r.command)+(r.output_summary?' — '+esc(r.output_summary):'')+'</div>').join(''),tests.length);
    html+='<details id="workAttempts" class="dsec"><summary>'+glyph['chevron-right']+'Work attempts</summary></details>';
    html+=section('Activity',events.length?'<div class="tlfeed">'+events.map(e=>
      '<div class="tlitem"><div class="td task_event"></div><div><div class="tx">'+esc(e.by_agent)+' · '+esc(e.event_type)+
      (e.phase?' → '+esc(e.phase):'')+'</div><div class="tx">'+esc(e.message)+'</div><div class="tts">'+fmtTime(e.created_at)+
      '</div></div></div>').join('')+'</div>':'<p>No events</p>',events.length);
    html+=section('Messages',(messages.length>12?'<p>Latest 12 messages</p>':'')+(messages.length?messages.slice(-12).map(m=>
      '<div class="dmsg"><div class="dmsg-h">'+esc(m.from_agent)+' → '+esc(m.to_agent)+' · '+esc(m.kind)+
      '</div><div class="dmsg-b">'+esc((m.content||'').slice(0,800))+'</div>'+workPreviewHtml(m)+'</div>').join(''):'<p>No messages</p>'),messages.length);
    showTaskPanel(t.id,html+'</div>');
    window.BusUI?.handoff(byId('drawer').querySelector('.task-overview'),t,tests);
    mountWorkAttempts(t,current);
  }`,
  "function openThread(rootId){var current=drawerTicket();var d=document.getElementById('drawer');d.classList.add('open');d.innerHTML='<div class=\"drawer-bd\" onclick=\"closeDrawer()\"></div><div class=\"drawer-panel\"><div class=\"empty\">Loading thread…</div></div>';api('/api/thread?root='+rootId).then(function(r){if(!current())return;if(r.error){d.innerHTML='<div class=\"drawer-bd\" onclick=\"closeDrawer()\"></div><div class=\"drawer-panel\"><div class=\"empty\">'+esc(r.error.message||'not found')+'</div></div>';return;}if(!inScope(r.root)){drawerError(current,'Thread outside this project or team.');return;}r.replies=r.replies.filter(inScope);r.count=r.replies.length;renderThreadDrawer(r);}).catch(function(e){drawerError(current,e.message);});}window.openThread=openThread;",
  "function threadMsgHtml(m,isRoot){var av=ava(m.from_agent);return '<div class=\"grp\">'+(localComposer.v2()?agentBadge(m.from_agent==='human:local-ui'?'You':m.from_agent):'<div class=\"ava '+(av.online?'online':'')+'\" style=\"background:'+av.grad+'\">'+esc(av.ini)+'</div>')+'<div class=\"col\"><div class=\"head\"><span class=\"nm\">'+esc(m.from_agent)+'</span><span class=\"role\">'+esc(m.kind)+'</span><span class=\"tm\">'+fmtTime(m.created_at)+'</span></div><div class=\"bub '+(isRoot?'msg':'reply')+'\"><div class=\"bub-text\">'+localComposer.format(m.content||'')+'</div>'+workPreviewHtml(m)+'<div class=\"id\">#'+m.id+' → '+esc(m.to_agent)+'</div>'+(localComposer.v2()&&localComposer.matches(m)?'<button class=\"replies-link\" data-thread-reply=\"'+m.id+'\">Reply</button>':'')+'</div></div></div>';}",
  "function renderThreadDrawer(r){var root=r.root;var H='';H+='<div class=\"dk-head\"><span class=\"dk-close\" onclick=\"closeDrawer()\">✕ close</span><span class=\"dk-id\">thread · rooted at #'+root.id+'</span><div class=\"dk-title\">'+r.count+' '+(r.count===1?'reply':'replies')+'</div></div><div class=\"dk-body\">';H+='<div class=\"dsec\">Root message</div>'+threadMsgHtml(root,true);H+='<div class=\"dsec\">Replies</div>'+(r.replies.length?r.replies.map(function(m){return threadMsgHtml(m,false);}).join(''):'<div class=\"empty\">no replies yet</div>');H+='</div>';document.getElementById('drawer').innerHTML='<div class=\"drawer-bd\" onclick=\"closeDrawer()\"></div><div class=\"drawer-panel\">'+H+'</div>';",
  `if(localComposer.v2()){
    const records=[root,...r.replies];
    for(const button of document.querySelectorAll('#drawer [data-thread-reply]')){
      button.onclick=()=>{
        const record=records.find(m=>m.id===Number(button.dataset.threadReply));
        if(!inScope(record)||!localComposer.matches(record))return;
        closeDrawer();
        localComposer.replyTo({...record,content_preview:record.content||''});
      };
    }
  }}`,
  `function renderPal(){
    const inp=byId('palIn'),list=byId('palList');
    ui._palItems=palItems(inp.value);
    if(!ui._palItems.length||ui._palIdx>=ui._palItems.length)ui._palIdx=0;
    list.innerHTML=ui._palItems.map((it,i)=>'<button type="button" id="hit-'+i+'" role="option" tabindex="-1" aria-selected="'+(i===ui._palIdx)+'" class="pal-row '+(i===ui._palIdx?'active':'')+'" onclick="palExec('+i+')"><span class="pk">'+it.k+'</span><span class="pt">'+esc(it.t)+'</span><span class="ph">'+esc(it.h||'')+'</span></button>').join('')||'<p class="pal-empty">No matches</p>';
    const active=list.querySelector('.active');
    if(active){inp.setAttribute('aria-activedescendant',active.id);active.scrollIntoView({block:'nearest'})}
    else inp.removeAttribute('aria-activedescendant');
  }
  function palExec(i){const it=ui._palItems[i];closePal();if(it)it.run()}
  function openPal(){
    const p=byId('pal');
    p.classList.add('open');
    p.innerHTML='<div class="pal-bd" onclick="closePal()"></div><div class="pal-panel"><input id="palIn" role="combobox" aria-expanded="true" aria-controls="palList" aria-label="Search this project" placeholder="Search tasks, messages, agents and views…" autocomplete="off"/><div class="pal-list" id="palList" role="listbox"></div></div>';
    ui._palIdx=0;
    const inp=byId('palIn');
    inp.oninput=()=>{ui._palIdx=0;renderPal()};
    inp.onkeydown=e=>{
      if(e.key==='Enter'){e.preventDefault();palExec(ui._palIdx);return}
      if(e.key==='Tab'){e.preventDefault();return}
      if(e.key!=='ArrowUp'&&e.key!=='ArrowDown')return;
      e.preventDefault();
      ui._palIdx=Math.max(0,Math.min(ui._palItems.length-1,ui._palIdx+(e.key==='ArrowDown'?1:-1)));
      renderPal();
    };
    inp.focus();renderPal();
  }
  function closePal(){
    const p=byId('pal');
    if(p.classList.contains('open'))byId('cmdkBtn').focus();
    p.classList.remove('open');p.replaceChildren();
    ui._palItems=[];
  }`,
  "document.addEventListener('keydown',function(e){if(document.querySelector('dialog[open]'))return;if(e.key==='Escape'){closeDrawer();closePal();}if((e.metaKey||e.ctrlKey)&&(e.key==='k'||e.key==='K')){e.preventDefault();openPal();}});",
  "(function(){var ck=document.getElementById('cmdkBtn');if(ck)ck.onclick=openPal;})();",
  "(function(){var mb=document.getElementById('mainBody');if(mb)mb.addEventListener('scroll',function(){ui.chat.atBottom=(mb.scrollHeight-mb.scrollTop-mb.clientHeight)<80;});})();",
  contextClientJs(),
  receiverCheckClientJs(),
  "bootWorkspace();",
].join("\n");
