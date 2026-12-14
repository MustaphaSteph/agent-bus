import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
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
  timeseries,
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
import { memoryJobsPage, memoryReviewConflictPage, parseMemoryPublishRequest, parseMemoryReviewRequest } from "../ui/memory-jobs.js";
import { threadDigestPage } from "./thread-digest-ui.js";
import { attemptDrawerScript, taskAttemptPage } from "./work-attempts-ui.js";
import { assessmentFormPage } from "./knowledge-assessment-ui.js";
import { assessKnowledgeAsOperator } from "../bus.js";
import { receiverCheckDialog, receiverCheckCss, receiverCheckClientJs } from "./receiver-check-ui.js";
import { approvedPlansHtml, approvedPlansCss, approvedPlansJs, approvedPlansRead, approvedPlansWrite } from "./approved-plans-ui.js";
import { liveCss, liveScript } from "../core/live-view.js";
import { readProjectPulse } from "../bus.js";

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
  const url = `http://${host}:${port}`;
  console.log(kleur.green("agent-bus ui"));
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

async function handleRequest(req: IncomingMessage, res: ServerResponse, defaultScope: ScopeOptions, writeToken: string): Promise<void> {
  const url = new URL(req.url ?? "/", "http://agent-bus.local");
  try {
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
      const hash = new URLSearchParams({v:"plans",p:url.searchParams.get("project") || "*"});
      for (const [name,field] of [["team","t"],["repo_id","repo_id"],["plan_key","plan_key"]] as const) {
        const value = url.searchParams.get(name);
        if (value) hash.set(field,value);
      }
      res.setHeader("location", "/#" + hash);
      return send(res,302,"","text/plain");
    }
    if (["/approved-plans", "/approved-plans.css", "/approved-plans.js"].includes(url.pathname)) {
      if (req.method !== "GET") { send(res, 405, "Use GET", "text/plain"); return; }
      if (!localProposalRequestAllowed(req, false)) { send(res, 403, "Local navigation required", "text/plain"); return; }
      res.setHeader("content-security-policy", "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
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
      res.setHeader("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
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
      send(res, 200, html(), "text/html; charset=utf-8");
      return;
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
      sendJson(res, scopes());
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
      sendJson(res, buildState(scopeFromQuery(url, defaultScope)));
      return;
    }
    if (url.pathname === "/api/metrics") {
      const scope = scopeFromQuery(url, defaultScope);
      const buckets = url.searchParams.get("buckets");
      const windowH = url.searchParams.get("window_h");
      const days = url.searchParams.get("days");
      sendJson(res, timeseries({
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
      sendJson(res, { ...result, messages: result.messages.map(withWorkPreview) });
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

function buildState(scope: ScopeOptions): UiState {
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
  const tasks = listTasks({ ...scope, include_terminal: true, limit: 120 });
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
  <title>Agent Bus Cockpit</title>
  <link rel="stylesheet" href="/app.css" />
</head>
<body>
  <header class="top">
    <div class="brand"><div class="logo">AB</div><div><div class="ey">command center</div><h1>Agent Bus</h1></div></div>
    <div class="kpis" id="kpis"></div>
    <div class="tr"><span class="cmdk" id="cmdkBtn" title="Jump anywhere">⌘K</span><span class="cmdk" id="scopeText">loading…</span><span class="clock"><span class="dotlive"></span><span id="clock">live</span></span></div>
  </header>
  <div class="shell">
    <nav class="sidebar" id="cockpit-sidebar">
      <div class="s-grp">Views</div>
      <div class="viewitem" data-view="attention"><span class="g">⚡</span>Attention<span class="c alert" id="vc-attention"></span></div>
      <div class="viewitem" data-view="kanban"><span class="g">▤</span>Kanban<span class="c" id="vc-kanban"></span></div>
      <div class="viewitem" data-view="activity"><span class="g">◴</span>Activity<span class="c" id="vc-activity"></span></div>
      <div class="viewitem" data-view="people"><span class="g">◉</span>People<span class="c" id="vc-people"></span></div>
      <button type="button" class="viewitem ctx-nav" data-view="knowledge">Knowledge</button>
      <button type="button" class="viewitem ctx-nav" data-view="git">Git tracking</button>
      <a class="viewitem ctx-nav" href="/history">History search</a>
      <a class="viewitem ctx-nav" href="/semantic">Knowledge recall</a>
      <a class="viewitem ctx-nav" id="live-plans" href="/plans">Live plans</a>
      <a class="viewitem ctx-nav" href="/approved-plans">Approved plans</a>
      ${process.env.AGENT_BUS_MEMORY_MAINTENANCE === "1" ? '<a id="memory-jobs-link" class="viewitem ctx-nav" href="/memory-jobs">Memory proposals</a>' : ''}
      <a class="viewitem ctx-nav" href="/thread-digest">Thread digest</a>
      <div class="s-grp">Projects <span id="projCount"></span></div>
      <div id="projects"></div>
    </nav>
    <main id="plan-panel" aria-label="Live plans" hidden>
      <button type="button" id="plan-menu" aria-expanded="false" aria-controls="cockpit-sidebar" aria-label="Toggle navigation" title="Toggle navigation"></button>
    </main>
    <div class="center">
      <div class="metrics-strip" id="metrics"></div>
      <div class="chat-card">
        <div class="chat-head" id="mainHead"></div>
        <div class="scroller" id="mainBody"></div>
        <div class="chat-foot" id="mainFoot"></div>
      </div>
    </div>
    <aside class="right" id="right"></aside>
  </div>
  <div class="drawer-wrap" id="drawer"></div>
  <div class="pal-wrap" id="pal"></div>
  <dialog id="workDialog" aria-labelledby="workHeading"><form method="dialog"><h2 id="workHeading">Message</h2><button>Close</button></form><div data-work-body></div></dialog>
  ${receiverCheckDialog}
  <script src="/app.js"></script>
</body>
</html>`;
}

function css(): string {
  return `:root{
  --bg:#070a0e; --panel:#0f141b; --panel-2:#141b24; --panel-3:#19212b; --line:#1f2630; --line-soft:#161c24;
  --text:#eaf1f8; --muted:#8a98a8; --soft:#566270;
  --accent:#3ad6b6; --blue:#6ea8fe; --purple:#c79bff; --amber:#f4c06a; --red:#ff6f6f; --green:#62d98a;
  --mono:ui-monospace,SFMono-Regular,Menlo,monospace;
  font-family:Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;
}
*{box-sizing:border-box}
body{margin:0;background:
  radial-gradient(900px 380px at 12% -12%,rgba(58,214,182,.10),transparent 60%),
  radial-gradient(700px 360px at 98% -8%,rgba(110,168,254,.08),transparent 55%),
  var(--bg);color:var(--text);height:100vh;overflow:hidden}
h1,h2,h3,h4,p{margin:0}.mono{font-family:var(--mono)}button{font:inherit}
.top{height:58px;display:flex;align-items:center;justify-content:space-between;padding:0 18px;border-bottom:1px solid var(--line-soft);background:rgba(7,10,14,.7);backdrop-filter:blur(14px)}
.brand{display:flex;align-items:center;gap:11px;width:230px}
.logo{width:30px;height:30px;border-radius:8px;background:linear-gradient(135deg,var(--accent),var(--blue));display:grid;place-items:center;color:#04130f;font-weight:800}
.brand .ey{font-size:9px;letter-spacing:.16em;text-transform:uppercase;color:var(--accent)}.brand h1{font-size:16px;font-weight:760}
.kpis{display:flex;gap:8px;flex-wrap:wrap}
.kchip{display:flex;align-items:center;gap:8px;background:var(--panel);border:1px solid var(--line-soft);border-radius:10px;padding:6px 12px}
.kchip .v{font-family:var(--mono);font-weight:700;font-size:15px}.kchip .l{font-size:10px;color:var(--muted);text-transform:uppercase;letter-spacing:.07em}
.kchip.alert .v{color:var(--red)}
.tr{display:flex;align-items:center;gap:12px}
.cmdk{font-size:12px;color:var(--muted);border:1px solid var(--line);border-radius:8px;padding:5px 9px;max-width:240px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.clock{font-family:var(--mono);font-size:13px;color:var(--muted);display:flex;align-items:center;gap:7px}
.dotlive{width:8px;height:8px;border-radius:50%;background:var(--accent);box-shadow:0 0 14px var(--accent)}
.shell{display:grid;grid-template-columns:248px 1fr 326px;height:calc(100vh - 58px)}
.sidebar{border-right:1px solid var(--line-soft);overflow-y:auto;padding:12px 10px}
#plan-panel{--plan-font:Inter,ui-sans-serif,system-ui,sans-serif}
#plan-menu{display:none}
.plan-mode .center,.plan-mode .right{display:none}
body.plan-mode .shell{grid-template-columns:220px minmax(0,1fr);height:calc(100dvh - 58px)}
.plan-mode #live-plans{color:var(--accent);background:var(--panel-2)}
.plan-mode .viewitem{text-decoration:none}
@media(max-width:980px){.plan-mode .kpis{display:none}}
@media(max-width:820px){
  body.plan-mode .shell{grid-template-columns:minmax(0,1fr);grid-template-rows:minmax(0,1fr)}
  .plan-mode .sidebar{display:none}
  .plan-mode.menu-open .sidebar{display:block;position:absolute;z-index:10;top:108px;bottom:0;left:0;width:min(85%,300px);background:var(--bg);box-shadow:0 14px 36px #0006}
  .plan-mode #plan-menu{display:grid;place-items:center;color:var(--text);cursor:pointer;background:none;border:0;width:34px;height:40px;flex:none}
  .plan-mode .brand{width:auto}.plan-mode .cmdk{display:none}
}
.s-grp{font-size:10px;text-transform:uppercase;letter-spacing:.1em;color:var(--soft);margin:14px 8px 6px;display:flex;justify-content:space-between}
.viewitem{display:flex;align-items:center;gap:10px;padding:8px 10px;border-radius:9px;cursor:pointer;color:var(--muted);font-size:13px}
.viewitem:hover{background:var(--panel)}.viewitem.active{background:var(--panel-2);color:var(--text)}
.viewitem .g{width:16px;text-align:center}.viewitem .c{margin-left:auto;font-family:var(--mono);font-size:11px;color:var(--soft)}
.viewitem .c.alert{color:var(--red)}
.proj{border-radius:10px;margin-bottom:2px}
.proj-row{display:flex;align-items:center;gap:10px;padding:9px 10px;border-radius:9px;cursor:pointer;color:var(--text)}
.proj-row:hover{background:var(--panel)}
.proj.active>.proj-row{background:var(--panel-2);box-shadow:inset 2px 0 0 var(--accent)}
.proj-row .chev{color:var(--soft);font-size:10px;transition:transform .15s;width:10px}
.proj.open .chev{transform:rotate(90deg)}
.proj-row .pava{width:26px;height:26px;border-radius:8px;background:var(--panel-3);display:grid;place-items:center;font-size:10px;font-weight:800;color:var(--text);flex:none}
.proj-row .pname{font-size:13.5px;font-weight:600;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.proj-row .pmeta{font-size:10px;color:var(--soft);font-family:var(--mono)}
.proj-row .badge,.team-row .badge{min-width:16px;height:16px;border-radius:8px;background:var(--red);color:#1a0707;font-size:9px;font-weight:800;display:grid;place-items:center;padding:0 4px}
.teams{display:none;padding:2px 0 6px 14px}
.proj.open .teams{display:block}
.team-row{display:flex;align-items:center;gap:9px;padding:7px 10px;border-radius:8px;cursor:pointer;color:var(--muted);font-size:12.5px}
.team-row:hover{background:var(--panel)}.team-row.active{background:var(--panel-2);color:var(--text)}
.team-row .d{width:7px;height:7px;border-radius:50%;background:var(--soft);flex:none}.team-row .d.on{background:var(--accent);box-shadow:0 0 9px var(--accent)}
.team-row .tn{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.team-row .tc{font-family:var(--mono);font-size:10px;color:var(--soft)}
.center{display:flex;flex-direction:column;min-width:0;overflow:hidden;padding:14px;gap:12px}
.metrics-strip{display:grid;grid-template-columns:repeat(4,1fr);gap:12px}
.mtile{background:linear-gradient(180deg,var(--panel),#0c1118);border:1px solid var(--line-soft);border-radius:14px;padding:12px 14px}
.mtile h3{font-size:10px;text-transform:uppercase;letter-spacing:.09em;color:var(--muted);margin-bottom:7px}
.mtile .big{font-family:var(--mono);font-size:26px;font-weight:740;line-height:1}
.mtile .sub{font-size:10.5px;color:var(--soft);margin-top:4px}
.mtile .up{color:var(--green)}.mtile .down{color:var(--red)}
svg.spark{width:100%;height:26px;display:block;margin-top:6px}
.chat-card{flex:1;display:flex;flex-direction:column;overflow:hidden;background:linear-gradient(180deg,var(--panel),#0c1118);border:1px solid var(--line-soft);border-radius:16px}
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
.pgroup h4{font-size:11px;text-transform:uppercase;letter-spacing:.09em;color:var(--soft);margin:0 0 8px;display:flex;gap:8px;align-items:center}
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
.right{border-left:1px solid var(--line-soft);overflow-y:auto;padding:14px;display:flex;flex-direction:column;gap:12px}
.card{background:linear-gradient(180deg,var(--panel),#0c1118);border:1px solid var(--line-soft);border-radius:14px;padding:14px}
.card h3{font-size:11px;letter-spacing:.09em;text-transform:uppercase;color:var(--muted);margin-bottom:11px;display:flex;justify-content:space-between}
.attn{display:flex;flex-direction:column;gap:8px}
.attn-row{display:grid;grid-template-columns:64px 1fr;gap:9px;background:var(--panel-2);border:1px solid var(--line-soft);border-left:3px solid var(--line);border-radius:10px;padding:9px 11px}
.attn-row.stale{border-left-color:var(--amber)}.attn-row.review{border-left-color:var(--purple)}.attn-row.blocked{border-left-color:var(--red)}.attn-row.ack{border-left-color:var(--blue)}.attn-row.conflict{border-left-color:var(--red)}
.attn-row .sev{font-size:9px;font-weight:800;letter-spacing:.06em}
.attn-row.stale .sev{color:var(--amber)}.attn-row.review .sev{color:var(--purple)}.attn-row.blocked .sev{color:var(--red)}.attn-row.ack .sev{color:var(--blue)}.attn-row.conflict .sev{color:var(--red)}
.attn-row strong{font-size:12px}.attn-row p{font-size:10.5px;color:var(--muted);margin-top:2px}
.heat{display:grid;gap:5px}
.heat-row{display:grid;grid-template-columns:96px 1fr;gap:8px;align-items:center}
.heat-row .tname{font-size:11px;color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cells{display:flex;gap:3px;flex-wrap:wrap}
.cell{width:14px;height:14px;border-radius:3px;background:#1b232d}
.cell.working{background:var(--accent)}.cell.idle{background:var(--blue)}.cell.waiting_review{background:var(--purple)}.cell.blocked{background:var(--red)}.cell.sleeping{background:#3a4654}.cell.stale{background:var(--amber)}
.legend{display:flex;gap:9px;margin-top:9px;font-size:9.5px;color:var(--muted);flex-wrap:wrap}
.legend i{display:inline-block;width:8px;height:8px;border-radius:2px;margin-right:4px;vertical-align:-1px}
.kmini{display:grid;grid-template-columns:repeat(2,1fr);gap:8px}
.klane{background:var(--panel-2);border:1px solid var(--line-soft);border-radius:9px;padding:9px}
.klane .kt{font-size:9.5px;text-transform:uppercase;letter-spacing:.07em;color:var(--muted);display:flex;justify-content:space-between;margin-bottom:6px}
.kcard{background:#0e141b;border:1px solid var(--line-soft);border-radius:6px;padding:6px;font-size:10.5px;margin-bottom:5px}
.kcard .id{font-family:var(--mono);color:var(--accent);font-size:9.5px}
.bars{display:flex;align-items:flex-end;gap:6px;height:54px}
.bar{flex:1;background:linear-gradient(180deg,var(--blue),rgba(110,168,254,.22));border-radius:4px 4px 0 0;min-height:3px}
.dec{font-size:12px;color:#c9d2dc;padding:8px 0;border-top:1px solid var(--line-soft);line-height:1.4}
.dec:first-child{border-top:0}.dec small{color:var(--soft);display:block;margin-top:2px}
.empty{color:var(--soft);font-size:12px;padding:16px;text-align:center}
.afrow,.attn-row,.kcard{cursor:pointer}
.afrow:hover,.attn-row:hover,.kcard:hover{border-color:var(--line)}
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
@media(max-width:1180px){.shell{grid-template-columns:220px 1fr}.right{display:none}.metrics-strip{grid-template-columns:repeat(2,1fr)}}
@media(max-width:700px){
  body:has(#mainBody .work-preview) .shell{grid-template-columns:minmax(0,1fr);grid-template-rows:auto minmax(0,1fr)}
  body:has(#mainBody .work-preview) .sidebar{max-height:6rem;border-bottom:1px solid var(--line)}
  body:has(#mainBody .work-preview) :is(.kpis,.metrics-strip){display:none}
  body:has(#mainBody .work-preview) .tr{min-width:0}body:has(#mainBody .work-preview) .brand{width:auto;flex:none}
  body:has(#mainBody .work-preview) .center{padding:6px}
  body:has(#mainBody .work-preview) .chat-head{flex-wrap:wrap;gap:6px}
  .grp:has(.work-preview){grid-template-columns:30px minmax(0,1fr);padding:5px 8px;gap:8px}
  .bub:has(.work-preview){max-width:100%}
}
` + contextCss() + receiverCheckCss;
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
  return liveScript + "\n" + CLIENT_JS;
}

// Client script served at /app.js. Plain ES5-ish JS using string concatenation
// (no template literals) so it lives safely inside this module's template.
const CLIENT_JS = [
  "var ui={scopes:null,state:null,metrics:null,sel:{project:'*',team:null,view:'chat'},inited:false,",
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
  "function qScope(){var p=new URLSearchParams();p.set('project',ui.sel.project==='__null__'?'*':(ui.sel.project||'*'));if(ui.sel.team&&ui.sel.team!=='__null__')p.set('team',ui.sel.team);return p;}",
  "function chatKey(){return (ui.sel.project||'*')+'|'+(ui.sel.team||'');}",
  "document.getElementById('live-plans').onclick=function(){var p=qScope();if(p.get('project')==='*')p.delete('project');this.href='/plans?'+p;};",
  `let planKey,closePlan;
  const planPanel=document.getElementById("plan-panel"),planMenu=document.getElementById("plan-menu");
  function planNav(open){
    document.body.classList.toggle("menu-open",open);
    planMenu.setAttribute("aria-expanded",String(open));
  }
  planMenu.onclick=()=>planNav(!document.body.classList.contains("menu-open"));
  document.addEventListener("keydown",e=>{if(e.key==="Escape")planNav(false)});
  document.addEventListener("click",e=>{if(e.target!==planMenu&&!e.target.closest("#cockpit-sidebar,#plan-menu"))planNav(false)});
  function syncPlan(){
    const active=ui.sel.view==="plans";
    const key=active?location.hash:null;
    if(planKey===key)return active;
    planKey=key;
    planNav(false);
    if(closePlan)closePlan();
    closePlan=null;
    planPanel.hidden=!active;
    document.body.classList.toggle("plan-mode",active);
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
  // null-bucket client filter for state (bus has no IS-NULL-only query)
  "function applyNullFilters(st){var pn=ui.sel.project==='__null__',tn=ui.sel.team==='__null__';if(!pn&&!tn)return st;var keep=function(p,t){return (!pn||p==null)&&(!tn||t==null);};st.agents=st.agents.filter(function(a){return keep(a.project,a.team);});st.tasks=st.tasks.filter(function(t){return keep(t.project,t.team);});st.activity=st.activity.filter(function(it){var o=it.message||it.event||it.decision||it.memory||it.test_result||{};return keep(o.project,o.team);});var b=st.cockpit.board;var ft=function(arr){return (arr||[]).filter(function(t){return keep(t.project,t.team);});};b.active_tasks=ft(b.active_tasks);b.open_tasks=ft(b.open_tasks);b.blocked_tasks=ft(b.blocked_tasks);b.waiting_review=ft(b.waiting_review);b.waiting_acknowledgement=ft(b.waiting_acknowledgement);b.stale_tasks=ft(b.stale_tasks);b.overdue_tasks=ft(b.overdue_tasks);b.checkin_due_tasks=ft(b.checkin_due_tasks);st.stats.online=st.agents.filter(function(a){return a.presence==='online';}).length;st.stats.working=st.agents.filter(function(a){return a.status==='working';}).length;st.stats.active_tasks=b.active_tasks.length;st.stats.attention=b.blocked_tasks.length+b.stale_tasks.length+b.overdue_tasks.length+b.checkin_due_tasks.length+b.waiting_review.length+b.waiting_acknowledgement.length+b.scope_conflicts.length;return st;}",
  // hash routing
  "function readHash(){var h=location.hash.replace(/^#/,'');if(!h)return;var q=new URLSearchParams(h);if(q.has('p'))ui.sel.project=q.get('p');ui.sel.team=q.has('t')?q.get('t'):null;if(q.has('v'))ui.sel.view=q.get('v');ui._deepTask=q.has('task')?Number(q.get('task')):null;}",
  "function writeHash(){var q=new URLSearchParams();q.set('p',ui.sel.project||'*');if(ui.sel.team)q.set('t',ui.sel.team);q.set('v',ui.sel.view);history.replaceState(null,'','#'+q.toString());}",
  // selection
  "function setView(v){ui.sel.view=v;document.querySelectorAll('.team-row').forEach(function(x){x.classList.remove('active');});afterSel();}",
  "function pickTeam(pk,tk){ui.sel.project=pk;ui.sel.team=tk;ui.sel.view='chat';afterSel();}",
  "function afterSel(){closeDrawer();writeHash();render();tick();}",
  "window.setView=setView;window.pickTeam=pickTeam;",
  "function activeTasksForAgent(name){return (ui.state.tasks||[]).filter(function(t){return t.claimed_by===name&&['claimed','working','blocked'].indexOf(t.state)>=0;});}",
  "function deleteMember(name){var active=activeTasksForAgent(name);var msg='Remove '+name+' from the live roster?\\n\\nHistory is preserved.'+(active.length?'\\n\\nActive tasks: '+active.map(function(t){return '#'+t.id;}).join(', '):'');if(!confirm(msg))return;postApi('/api/remove-agent',{name:name}).then(function(r){if(r.error&&r.error.code==='AGENT_HAS_ACTIVE_TASKS'){if(confirm(r.error.message+'\\n\\nRelease these tasks back to open and remove the member?'))return postApi('/api/remove-agent',{name:name,release_tasks:true});return r;}return r;}).then(function(r){if(!r)return;if(r.error){alert(r.error.code+': '+r.error.message);return;}tick();});}",
  "function deleteCurrentTeam(){if(!ui.sel.team||ui.sel.team==='__null__')return;var team=ui.sel.team;var active=(ui.state.tasks||[]).filter(function(t){return t.team===team&&['claimed','working','blocked'].indexOf(t.state)>=0;});var msg='Delete team #'+team+' from live boards?\\n\\nMembers are removed and history is preserved without the team label.'+(active.length?'\\n\\nActive tasks: '+active.map(function(t){return '#'+t.id;}).join(', '):'');if(!confirm(msg))return;postApi('/api/delete-team',{team:team,project:ui.sel.project==='__null__'?undefined:ui.sel.project}).then(function(r){if(r.error&&r.error.code==='TEAM_HAS_ACTIVE_TASKS'){if(confirm(r.error.message+'\\n\\nRelease these tasks back to open and delete the team?'))return postApi('/api/delete-team',{team:team,project:ui.sel.project==='__null__'?undefined:ui.sel.project,release_tasks:true});return r;}return r;}).then(function(r){if(!r)return;if(r.error){alert(r.error.code+': '+r.error.message);return;}ui.sel.team=null;writeHash();ui.chat.scope='';tick();});}",
  "window.deleteMember=deleteMember;window.deleteCurrentTeam=deleteCurrentTeam;",
  // main fetch loop
  "function tick(){var qs=qScope().toString();return Promise.all([api('/api/scopes'),api('/api/state?'+qs),api('/api/metrics?'+qs)]).then(function(res){var sc=res[0],st=res[1],me=res[2];if(!sc.error)ui.scopes=sc;if(!st.error)ui.state=applyNullFilters(st);if(!me.error)ui.metrics=me;var next;if(ui.chat.scope!==chatKey()){next=loadChat(true);}else if(ui.sel.view==='chat'){next=refreshLatest();}else{next=Promise.resolve();}return next;}).then(function(){render();}).catch(function(e){var b=document.getElementById('mainBody');if(b)b.innerHTML='<div class=\"empty\">Unable to read bus: '+esc(e.message||e)+'</div>';});}",
  // chat paging
  "function loadChat(reset){if(reset){ui.chat={msgs:[],cursor:null,hasMore:false,loading:false,scope:chatKey(),expanded:{},full:{},atBottom:true};}var p=qScope();p.set('limit','30');return api('/api/messages?'+p.toString()).then(function(r){if(r.error)return;ui.chat.msgs=r.messages.slice();ui.chat.cursor=r.next_cursor;ui.chat.hasMore=r.has_more;});}",
  "function expandMsg(id){if(ui.chat.expanded[id]){delete ui.chat.expanded[id];renderChat();return;}if(ui.chat.full[id]!=null){ui.chat.expanded[id]=1;renderChat();return;}api('/api/messages/'+id+'?full=1').then(function(r){if(r.error)return;var mm=r.message||{};ui.chat.full[id]=(mm.content!=null?mm.content:mm.content_preview);ui.chat.expanded[id]=1;renderChat();});}",
  "window.expandMsg=expandMsg;",
  "function loadEarlier(){if(!ui.chat.hasMore||ui.chat.loading)return;ui.chat.loading=true;var p=qScope();p.set('limit','30');if(ui.chat.cursor!=null)p.set('before',ui.chat.cursor);api('/api/messages?'+p.toString()).then(function(r){ui.chat.loading=false;if(r.error)return;ui.chat.msgs=r.messages.concat(ui.chat.msgs);ui.chat.cursor=r.next_cursor;ui.chat.hasMore=r.has_more;renderChat('earlier');});}",
  "function refreshLatest(){var p=qScope();p.set('limit','30');return api('/api/messages?'+p.toString()).then(function(r){if(r.error||!r.messages)return;var newest=ui.chat.msgs.length?ui.chat.msgs[ui.chat.msgs.length-1].id:0;var added=r.messages.filter(function(m){return m.id>newest;});if(added.length)ui.chat.msgs=ui.chat.msgs.concat(added);});}",
  "window.loadEarlier=loadEarlier;",
  // top-level render
  "function render(){if(!ui.scopes||!ui.state){return;}if(!ui.inited){initSelection();ui.inited=true;}document.getElementById('scopeText').textContent=ui.sel.team?(projDisplay(ui.sel.project)+' / #'+(ui.sel.team==='__null__'?'unteamed':ui.sel.team)):projDisplay(ui.sel.project);document.getElementById('clock').textContent=new Date().toLocaleTimeString([], {hour:'2-digit',minute:'2-digit',second:'2-digit'});renderKpis();renderSidebar();if(syncPlan())return;renderMetrics();renderMain();renderRight();receiverCheckSync();}",
  // Land on Attention — the first question a returning human asks is \"what needs me?\"
  "function initSelection(){if(location.hash){return;}var ps=ui.scopes.projects;if(ps&&ps.length){ui.sel.project=projKey(ps[0].project);ui.sel.team=null;ui.sel.view='attention';writeHash();}}",
  // kpis
  "function renderKpis(){var t=ui.scopes.totals;var arr=[[t.projects,'projects'],[t.teams,'teams'],[t.agents_online,'online'],[t.active_tasks,'tasks'],[t.attention,'attn',true]];document.getElementById('kpis').innerHTML=arr.map(function(k){return '<div class=\"kchip '+(k[2]?'alert':'')+'\"><span class=\"v\">'+k[0]+'</span><span class=\"l\">'+k[1]+'</span></div>';}).join('');}",
  // sidebar
  "function renderSidebar(){var st=ui.state.stats;document.getElementById('vc-attention').textContent=st.attention||'';document.getElementById('vc-kanban').textContent=(ui.state.tasks||[]).length;document.getElementById('vc-activity').textContent=(ui.state.activity||[]).length;document.getElementById('vc-people').textContent=(ui.state.agents||[]).length;document.getElementById('projCount').textContent=ui.scopes.totals.projects;",
  "  document.querySelectorAll('.viewitem').forEach(function(it){it.classList.toggle('active',it.dataset.view===ui.sel.view);});",
  "  var jobsLink=document.getElementById('memory-jobs-link');if(jobsLink){var jq=new URLSearchParams();['project','team'].forEach(function(k){var v=ui.sel[k];if(v&&v!=='*'&&v!=='__null__')jq.set(k,v);});jobsLink.href='/memory-jobs'+(jq.size?'?'+jq:'');}",
  "  document.getElementById('projects').innerHTML=ui.scopes.projects.map(function(p){var pk=projKey(p.project);var lbl=projDisplay(p.project==='*'?'*':pk);var ini=p.project===null?'~':initials(p.project);var open=(ui.sel.project===pk);var teams=p.teams.map(function(t){var tk=t.team===null?'__null__':t.team;var tn=t.team===null?'(unteamed)':'# '+t.team;var active=ui.sel.team===tk&&ui.sel.project===pk;return '<div class=\"team-row '+(active?'active':'')+'\" onclick=\"event.stopPropagation();pickTeam(\\''+esc(pk)+'\\',\\''+esc(tk)+'\\')\"><span class=\"d '+(t.online?'on':'')+'\"></span><span class=\"tn\">'+esc(tn)+'</span>'+(t.attention?'<span class=\"badge\">'+t.attention+'</span>':'<span class=\"tc\">'+(t.active_tasks?t.active_tasks+'t':t.agents_total+'a')+'</span>')+'</div>';}).join('');return '<div class=\"proj '+(open?'active open':'')+'\"><div class=\"proj-row\" onclick=\"this.parentElement.classList.toggle(\\'open\\')\"><span class=\"chev\">&#9654;</span><span class=\"pava\">'+esc(ini)+'</span><span class=\"pname\">'+esc(projDisplay(pk))+'</span>'+(p.attention?'<span class=\"badge\">'+p.attention+'</span>':'<span class=\"pmeta\">'+p.agents_online+'/'+p.agents_total+'</span>')+'</div><div class=\"teams\">'+teams+'</div></div>';}).join('');}",
  // metrics strip (real)
  "function renderMetrics(){var m=ui.metrics||{messages:[],activity:[],totals:{messages:0},deltas:{messages_pct:0},daily:{tasks_created:[]}};var st=ui.state.stats;var d=m.deltas.messages_pct;var dcls=d>0?'up':d<0?'down':'';var dtxt=(d>0?'+':'')+d+'% vs prev';",
  "  var h='';",
  "  h+='<div class=\"mtile\"><h3>Messages (24h)</h3><div class=\"big\">'+m.totals.messages+'</div><svg class=\"spark\" viewBox=\"0 0 200 24\" preserveAspectRatio=\"none\"><path d=\"'+spark(m.messages,200,22)+'\" fill=\"none\" stroke=\"#3ad6b6\" stroke-width=\"2\"/></svg><div class=\"sub '+dcls+'\">'+dtxt+'</div></div>';",
  "  h+='<div class=\"mtile\"><h3>Active tasks</h3><div class=\"big\">'+st.active_tasks+'</div><div class=\"sub\">'+st.open_tasks+' open · '+st.blocked+' blocked</div></div>';",
  "  h+='<div class=\"mtile\"><h3>Agents online</h3><div class=\"big\">'+st.online+' <span style=\"font-size:13px;color:var(--soft)\">/'+ui.state.agents.length+'</span></div><svg class=\"spark\" viewBox=\"0 0 200 24\" preserveAspectRatio=\"none\"><path d=\"'+spark(m.activity,200,22)+'\" fill=\"none\" stroke=\"#6ea8fe\" stroke-width=\"2\"/></svg></div>';",
  "  h+='<div class=\"mtile\"><h3>Attention</h3><div class=\"big\" style=\"color:'+(st.attention?'var(--red)':'var(--text)')+'\">'+st.attention+'</div><div class=\"sub\">'+ui.state.cockpit.board.blocked_tasks.length+' blocked · '+ui.state.cockpit.board.overdue_tasks.length+' overdue · '+ui.state.cockpit.board.waiting_review.length+' review</div></div>';",
  "  document.getElementById('metrics').innerHTML=h;}",
  // main view dispatch
  "function renderMain(){var v=ui.sel.view;var context=v==='knowledge'||v==='git';document.body.classList.toggle('context-view',context);if(context)return renderContextView();contextUi.request++;contextUi.key=null;if(v==='chat')return renderChat();var BODY=document.getElementById('mainBody');var top=BODY.scrollTop;var lefts=[];BODY.querySelectorAll('.board').forEach(function(b){lefts.push(b.scrollLeft);});var cols=[];BODY.querySelectorAll('.bcol .bbody').forEach(function(b){cols.push(b.scrollTop);});if(v==='kanban')renderKanban();else if(v==='activity')renderActivity();else if(v==='people')renderPeople();else renderAttention();BODY.scrollTop=top;BODY.querySelectorAll('.board').forEach(function(b,i){if(lefts[i]!=null)b.scrollLeft=lefts[i];});BODY.querySelectorAll('.bcol .bbody').forEach(function(b,i){if(cols[i]!=null)b.scrollTop=cols[i];});}",
  // chat (bubbles)
  "function dayLabel(ms){var d=new Date(ms),t=new Date();return d.toDateString()===t.toDateString()?'Today':d.toLocaleDateString([], {month:'short',day:'numeric'});}",
  "function renderChat(mode){var HEAD=document.getElementById('mainHead'),BODY=document.getElementById('mainBody'),FOOT=document.getElementById('mainFoot');var members={};var msgs=ui.chat.msgs;for(var i=0;i<msgs.length;i++){members[msgs[i].from_agent]=1;}var mh='';for(var k in members){mh+='<span class=\"mini-ava\" style=\"background:'+ava(k).grad+'\">'+esc(initials(k))+'</span>';}",
  "  var teamAction=(ui.sel.team&&ui.sel.team!=='__null__')?'<button class=\"dangerbtn\" onclick=\"deleteCurrentTeam()\">delete team</button>':'';",
  "  var prevH=BODY.scrollHeight,prevTop=BODY.scrollTop;",
  "  var answered={};for(var a=0;a<msgs.length;a++){if(msgs[a].reply_to!=null)answered[msgs[a].reply_to]=1;}",
  "  var byId={};for(var b=0;b<msgs.length;b++){byId[msgs[b].id]=msgs[b];}",
  "  var taskByThread={};(ui.state&&ui.state.tasks||[]).forEach(function(t){if(t.thread_id)taskByThread[t.thread_id]=t.id;});",
  "  var isNotif=function(m){if(m.work_preview||m.kind==='ask'||m.kind==='reply')return false;var c=m.content_preview||'';var n=TASK_VERB_RE.test(c)||TASK_STATE_RE.test(c);var idm=/task #(\\d+)/i.exec(c);return n&&(idm!=null||taskByThread[m.thread_id]!=null);};",
  "  var shown=ui.hideTaskMsgs?msgs.filter(function(m){return !isNotif(m);}):msgs;var hiddenCount=msgs.length-shown.length;",
  "  var toggle='<button class=\"chip-toggle '+(ui.hideTaskMsgs?'on':'')+'\" onclick=\"toggleTaskMsgs()\">'+(ui.hideTaskMsgs?'task noise hidden ('+hiddenCount+')':'hide task noise')+'</button>';",
  "  HEAD.innerHTML='<div class=\"ttl\">'+(ui.sel.team?'# '+esc(ui.sel.team==='__null__'?'unteamed':ui.sel.team):esc(projDisplay(ui.sel.project)))+' <span class=\"members\">'+mh+'</span></div><div class=\"meta\">'+toggle+' '+teamAction+' <span>'+shown.length+' loaded'+(ui.chat.hasMore?' · more available':'')+'</span></div>';",
  "  var html='';if(ui.chat.hasMore)html+='<div class=\"loadmore\"><button onclick=\"loadEarlier()\">↑ Load earlier</button></div>';",
  "  if(!shown.length)html+='<div class=\"empty\">'+(hiddenCount?'Only task notifications here ('+hiddenCount+' hidden).':'No messages in this scope yet.')+'</div>';",
  "  var lastDay=null,lastSender=null;",
  "  shown.forEach(function(m){var day=dayLabel(m.created_at);if(day!==lastDay){html+='<div class=\"daydiv\">'+day+'</div>';lastDay=day;lastSender=null;}var av=ava(m.from_agent);var self=ui.state.scope&&false;var ng=m.from_agent!==lastSender;var q=(m.reply_to!=null&&byId[m.reply_to])?byId[m.reply_to]:null;",
  "    html+='<div class=\"grp\">'+(ng?'<div class=\"ava '+(av.online?'online':'')+'\" style=\"background:'+av.grad+'\">'+esc(av.ini)+'</div>':'<div></div>')+'<div class=\"col\">';",
  "    if(ng)html+='<div class=\"head\"><span class=\"nm\">'+esc(m.from_agent)+'</span><span class=\"role\">'+esc(av.role||'agent')+'</span><span class=\"tm\">'+fmtTime(m.created_at)+'</span></div>';",
  "    var tcontent=(m.content_preview||'');var tidm=/task #(\\d+)/i.exec(tcontent);var tnotify=TASK_VERB_RE.test(tcontent)||TASK_STATE_RE.test(tcontent);var isTask=!m.work_preview&&(m.kind!=='ask'&&m.kind!=='reply')&&tnotify&&(tidm!=null||taskByThread[m.thread_id]!=null);var taskId=tidm?Number(tidm[1]):taskByThread[m.thread_id];var kc=m.kind==='ask'?'ask':m.kind==='reply'?'reply':(isTask?'task':'msg');html+='<div class=\"bub '+kc+'\">';",
  "    if(q)html+='<div class=\"quote\">↩ replying to <b>'+esc(q.from_agent)+'</b>: '+esc(q.content_preview.slice(0,64))+'…</div>';",
  "    var expanded=ui.chat.expanded[m.id];html+='<div class=\"bub-text\">'+md(expanded&&ui.chat.full[m.id]!=null?ui.chat.full[m.id]:m.content_preview)+'</div>';",
  "    html+=workPreviewHtml(m);if(m.truncated&&!m.work_preview)html+='<div class=\"collapsed\" onclick=\"expandMsg('+m.id+')\">'+(expanded?'⤡ Show less':'⤢ Large message · '+m.content_length+' chars · click to expand')+'</div>';",
  "    html+='<div class=\"kind-row\"><span class=\"kpill '+kc+'\">'+(m.kind==='ask'?'ask':m.kind==='reply'?'reply':(isTask?'task':'message'))+'</span>';",
  "    if(m.kind==='ask')html+='<span class=\"kpill '+(answered[m.id]?'done':'await')+'\">'+(answered[m.id]?'✓ answered':'⏳ awaiting reply')+'</span>';",
  "    else if(m.kind==='reply'&&!q)html+='<span class=\"kpill reply\">↩ in reply</span>';",
  "    if(isTask)html+='<span class=\"task-chip\" onclick=\"openTask('+taskId+')\">📋 #'+taskId+'</span>';",
  "    html+='</div>';",
  "    if(m.has_replies)html+='<div class=\"replies-link\" onclick=\"openThread('+m.id+')\">💬 '+m.replies_count+' '+(m.replies_count===1?'reply':'replies')+' · view thread</div>';",
  "    html+='<div class=\"id\">#'+m.id+' · '+esc(m.kind)+' → '+esc(m.to_agent)+'</div></div></div></div>';lastSender=m.from_agent;});",
  "  BODY.innerHTML=html;if(mode==='earlier'){BODY.scrollTop=BODY.scrollHeight-prevH+prevTop;}else if(mode==='reset'||ui.chat.atBottom!==false){BODY.scrollTop=BODY.scrollHeight;ui.chat.atBottom=true;}else{BODY.scrollTop=prevTop;}",
  "  FOOT.innerHTML='<span class=\"count\">'+shown.length+' messages'+(hiddenCount?' · '+hiddenCount+' task notifications hidden':'')+(ui.chat.hasMore?' (paged)':'')+'</span><div class=\"actions\">'+(ui.chat.hasMore?'<button onclick=\"loadEarlier()\">↑ earlier</button>':'')+'<span class=\"readonly\">read-only</span></div>';}",
  "function toggleTaskMsgs(){ui.hideTaskMsgs=!ui.hideTaskMsgs;renderChat();}window.toggleTaskMsgs=toggleTaskMsgs;",
  // kanban (canonical mutually exclusive column classifier matching src/core/workflow.ts)
  "function normPhase(p){return p?String(p).trim().toLowerCase().replace(/[\\s-]+/g,'_'):'';}",
  "function kanbanColumn(t){if(t.state==='completed'||t.state==='failed'||t.state==='canceled')return 'Done';if(t.state==='backlog')return 'Backlog';if(t.state==='open')return 'Todo';if(t.state==='claimed')return 'Accepted';if(t.state==='blocked')return 'Blocked';var p=normPhase(t.phase);if((t.review_required&&t.review_state==='pending')||p==='review'||p==='reviewing'||p==='waiting_review')return 'Review';if(p==='testing'||p==='test'||p==='qa'||p==='verification'||p==='verify')return 'Testing';return 'Doing';}",
  "function copyPromptText(text,btn){function done(){if(!btn)return;var prev=btn.textContent;btn.textContent='Copied ✓';btn.classList.add('copied');setTimeout(function(){btn.textContent=prev;btn.classList.remove('copied');},1600);}if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(text).then(done).catch(function(){fallbackCopy(text,done);});}else{fallbackCopy(text,done);}}",
  "function fallbackCopy(text,done){var ta=document.createElement('textarea');ta.value=text;ta.style.position='fixed';ta.style.opacity='0';document.body.appendChild(ta);ta.select();try{document.execCommand('copy');}catch(_){}document.body.removeChild(ta);done();}",
  "function copyBoardPrompt(btn){var proj=ui.sel.project&&ui.sel.project!=='*'?ui.sel.project:null;var team=ui.sel.team&&ui.sel.team!=='__null__'?ui.sel.team:null;var scope=(proj?'project \"'+proj+'\"':'all projects')+(team?' / team \"'+team+'\"':'');var text='Connect to agent-bus as a PM/coordinator for '+scope+'.\\n1. Register your session identity and read session_brief + project_board.\\n2. Triage Backlog/Todo tasks (ensure clear milestones, expected_output, and edit_scope).\\n3. Move tasks cleanly across Kanban: backlog -> open (Todo) -> claimed (Accepted) -> working (Doing) -> phase=\"testing\" + record_test_result -> phase=\"review\" / submit_review -> completed (Done).\\n4. Summarize blockers, pending reviews, and next assignments.';copyPromptText(text,btn);}window.copyBoardPrompt=copyBoardPrompt;",
  "function copyTaskPrompt(btn){var t=ui._currentTask;if(!t)return;var col=kanbanColumn(t);var isRev=col==='Review'||(t.review_required&&t.review_state==='pending');var scope=(t.project?'project \"'+t.project+'\"':'current project')+(t.team?' / team \"'+t.team+'\"':'');var lines=['Connect to agent-bus for '+scope+' and '+(isRev?'review':'work on')+' task #'+t.id+': \"'+t.title+'\".','Current Kanban column: '+col+' (state='+t.state+(t.phase?', phase='+t.phase:'')+').'];if(t.edit_scope&&t.edit_scope.length)lines.push('Edit scope: '+t.edit_scope.join(', '));if(isRev){lines.push('1. Register your reviewer identity (separate from holder) and inspect task_result(task_id='+t.id+').','2. Verify diff, test evidence, and expected_output.','3. Call submit_review(task_id='+t.id+', approved=true|false, notes=...) and notify the holder.');}else{lines.push('1. Register your session identity, inspect get_task(task_id='+t.id+'), and check decisions/memories.','2. Call claim_task(task_id='+t.id+') if unclaimed, then update_task(task_id='+t.id+', state=\"working\") when starting edits.','3. Run checks, call update_task(phase=\"testing\") + record_test_result, then '+(t.review_required?'set phase=\"review\" and request independent submit_review before completing.':'call update_task(state=\"completed\", result=...) when verified.'));}copyPromptText(lines.join('\\n'),btn);}window.copyTaskPrompt=copyTaskPrompt;",
  "function taskTimingFlags(t){var ts=Date.now();var od=t.deadline_at!=null&&t.deadline_at<ts&&['open','claimed','working','blocked'].indexOf(t.state)>=0;var cd=t.checkin_at!=null&&t.checkin_at<ts&&['claimed','working','blocked'].indexOf(t.state)>=0;return {overdue:od,checkin:cd};}",
  "function tcard(t){var o=ava(t.claimed_by||t.pending_assignee||t.requested_by);var stale=t.stale===true;var tf=taskTimingFlags(t);var flags='';if(t.state==='blocked')flags+='<span class=\"flag blocked\">blocked</span>';if(tf.overdue)flags+='<span class=\"flag overdue\">overdue</span>';if(tf.checkin)flags+='<span class=\"flag checkin\">check-in</span>';if(kanbanColumn(t)==='Review')flags+='<span class=\"flag review\">review</span>';if(stale)flags+='<span class=\"flag stale\">stale</span>';return '<div class=\"tcard\" onclick=\"openTask('+t.id+')\"><div class=\"tid\">#'+t.id+'</div><div class=\"ttitle\">'+esc(t.title)+'</div><div class=\"trow\"><span class=\"owner\"><span class=\"oava\" style=\"background:'+o.grad+'\">'+esc(initials(t.claimed_by||t.pending_assignee||t.requested_by))+'</span>'+esc(t.claimed_by||t.pending_assignee||t.requested_by||'-')+'</span></div><div class=\"trow\"><span class=\"mtag\">'+esc(t.mode||'task')+'</span><span class=\"mtag\">'+esc(t.phase||'—')+'</span>'+(t.milestone?'<span class=\"mtag\">'+esc(t.milestone)+'</span>':'')+flags+'</div></div>';}",
  "var KANBAN_LANES=[['backlog','Backlog'],['todo','Todo'],['accepted','Accepted'],['doing','Doing'],['testing','Testing'],['review','Review'],['blocked','Blocked'],['done','Done']];",
  "function kboard(tasks){return '<div class=\"board\">'+KANBAN_LANES.map(function(l){var cards=tasks.filter(function(t){return kanbanColumn(t)===l[1];});return '<div class=\"bcol '+l[0]+'\"><div class=\"bhead\"><span class=\"bname\"><span class=\"bdot\"></span>'+l[1]+'</span><span class=\"bcount\">'+cards.length+'</span></div><div class=\"bbody\">'+(cards.length?cards.map(tcard).join(''):'<div class=\"bempty\">—</div>')+'</div></div>';}).join('')+'</div>';}",
  // Milestone swimlanes: when any task carries a milestone, group the board by
  // milestone (named groups first, un-milestoned work last). The signature
  // includes a minute bucket so time-derived flags (overdue/check-in) refresh.
  "function renderKanban(){var HEAD=document.getElementById('mainHead'),BODY=document.getElementById('mainBody'),FOOT=document.getElementById('mainFoot');var tasks=ui.state.tasks||[];var sig=(ui.sel.project||'')+'|'+(ui.sel.team||'')+'|'+Math.floor(Date.now()/60000)+'|'+tasks.map(function(t){return t.id+':'+t.state+':'+(t.phase||'')+':'+(t.review_state||'')+':'+(t.milestone||'')+':'+(t.claimed_by||t.pending_assignee||t.requested_by||'');}).join(',');if(sig===ui._kanbanSig&&BODY.querySelector('.board'))return;ui._kanbanSig=sig;",
  "  var miles=[];tasks.forEach(function(t){if(t.milestone&&miles.indexOf(t.milestone)<0)miles.push(t.milestone);});miles.sort();",
  "  HEAD.innerHTML='<div class=\"view-head\"><div class=\"vt\">▤ Kanban <span class=\"vsub\">· '+esc(projDisplay(ui.sel.project))+(ui.sel.team?' / #'+esc(ui.sel.team):'')+(miles.length?' · '+miles.length+' milestone'+(miles.length===1?'':'s'):'')+'</span></div><div style=\"display:flex;align-items:center;gap:10px\"><button class=\"promptbtn\" onclick=\"copyBoardPrompt(this)\" title=\"Copy a ready-to-paste PM prompt for managing this Kanban board\">Copy PM prompt</button><span class=\"vsub\">'+tasks.length+' tasks</span></div></div>';",
  "  if(!miles.length){BODY.innerHTML=kboard(tasks);}else{var rest=tasks.filter(function(t){return !t.milestone;});var H='<div class=\"kwrap\">';miles.forEach(function(mst){var group=tasks.filter(function(t){return t.milestone===mst;});H+='<div class=\"mile-h\">◆ '+esc(mst)+' <span class=\"mc\">'+group.length+'</span></div>'+kboard(group);});if(rest.length)H+='<div class=\"mile-h\" style=\"color:var(--soft)\">no milestone <span class=\"mc\">'+rest.length+'</span></div>'+kboard(rest);H+='</div>';BODY.innerHTML=H;}",
  "  FOOT.innerHTML='<span class=\"count\">'+tasks.length+' tasks'+(miles.length?' · grouped by milestone':'')+'</span><span class=\"readonly\">read-only</span>';}",
  // activity
  "function renderActivity(){var HEAD=document.getElementById('mainHead'),BODY=document.getElementById('mainBody'),FOOT=document.getElementById('mainFoot');var items=(ui.state.activity||[]).slice().reverse();HEAD.innerHTML='<div class=\"view-head\"><div class=\"vt\">◴ Activity</div><div class=\"vsub\">recent first</div></div>';BODY.innerHTML='<div class=\"tlfeed\">'+(items.length?items.map(function(it){return '<div class=\"tlitem\"><div class=\"td '+esc(it.source)+'\"></div><div><div class=\"tx\"><span class=\"src\">'+esc(it.source.replace('_',' '))+'</span>'+esc(it.summary)+'</div>'+workPreviewHtml(it.message)+'<div class=\"tts\">'+fmtTime(it.at)+' · '+ago(it.at)+' ago</div></div></div>';}).join(''):'<div class=\"empty\">No activity yet.</div>')+'</div>';FOOT.innerHTML='<span class=\"count\">'+items.length+' events</span><span class=\"readonly\">read-only</span>';}",
  // people
  "var PORDER=['Blocked','Waiting review','Working','Idle','Stale / away','Sleeping'];",
  "function pbucket(a){if(a.presence==='paused')return 'Sleeping';if(a.presence==='stale')return a.status==='sleeping'?'Sleeping':'Stale / away';if(a.status==='blocked')return 'Blocked';if(a.status==='waiting_review')return 'Waiting review';if(a.status==='sleeping')return 'Sleeping';if(a.status==='working')return 'Working';return 'Idle';}",
  "function renderPeople(){var HEAD=document.getElementById('mainHead'),BODY=document.getElementById('mainBody'),FOOT=document.getElementById('mainFoot');var agents=ui.state.agents||[];var teamAction=(ui.sel.team&&ui.sel.team!=='__null__')?'<button class=\"dangerbtn\" onclick=\"deleteCurrentTeam()\">delete team</button>':'';HEAD.innerHTML='<div class=\"view-head\"><div class=\"vt\">◉ People <span class=\"vsub\">· '+agents.length+' agents · '+ui.state.stats.online+' online</span></div><div>'+teamAction+'</div></div>';if(!agents.length){BODY.innerHTML='<div class=\"empty\">No agents in this scope.</div>';FOOT.innerHTML='';return;}var groups={};agents.forEach(function(a){var b=pbucket(a);(groups[b]=groups[b]||[]).push(a);});BODY.innerHTML='<div class=\"people\">'+PORDER.filter(function(g){return groups[g];}).map(function(g){return '<div class=\"pgroup\"><h4>'+g+' <span style=\"color:var(--soft);font-family:var(--mono)\">'+groups[g].length+'</span></h4>'+groups[g].map(function(a){var av=ava(a.name);var caps=capGroups(a.capabilities||[]);var ring=a.presence==='online'?'online':a.presence==='stale'?'stale':'';var seen=a.age_s<60?a.age_s+'s':a.age_s<3600?Math.round(a.age_s/60)+'m':Math.round(a.age_s/3600)+'h';var stale=(a.presence==='stale'||a.presence==='paused');var bus=a.bus_version||'pre-0.30';var vstale=ui.state.version&&a.bus_version!==ui.state.version;var busHtml='bus '+esc(bus)+(vstale?' <span class=\"vwarn\" title=\"running an older agent-bus than this cockpit ('+esc(ui.state.version)+'); restart the session to update\">⟳ restart to update</span>':'');var listenPill=a.listening?'<span class=\"ps listening\" title=\"in a blocking inbox wait right now — messages will be picked up promptly\"><i></i>listening</span>':'';return '<div class=\"person\"><div class=\"pava2 '+ring+'\" style=\"background:'+av.grad+'\">'+esc(initials(a.name))+'</div><div><div class=\"pn\">'+esc(a.name)+'</div><div class=\"pm\">'+esc(a.role||'agent')+(caps?' · '+esc(caps):'')+' · #'+esc(a.team||'none')+' · '+busHtml+' · seen '+seen+(a.active_task_id?' · task #'+a.active_task_id:'')+'</div></div><div class=\"pacts\">'+listenPill+'<span class=\"ps '+(stale?'muted':esc(a.status))+'\" title=\"last reported: '+esc(a.status)+'\">'+esc(a.status)+(stale?' · stale':'')+'</span><button class=\"dangerbtn\" onclick=\"deleteMember(\\''+esc(a.name)+'\\')\">remove</button></div></div>';}).join('')+'</div>';}).join('')+'</div>';FOOT.innerHTML='<span class=\"count\">'+agents.length+' agents</span><span class=\"readonly\">presence + cleanup</span>';}",
  // attention
  "function attnRows(b){var rows=[];b.blocked_tasks.forEach(function(t){rows.push({sev:'blocked',label:'BLOCKED',id:t.id,title:t.title,note:t.blocked_reason||'no reason recorded',at:t.updated_at});});(b.overdue_tasks||[]).forEach(function(t){rows.push({sev:'blocked',label:'OVERDUE',id:t.id,title:t.title,note:'deadline passed',at:t.deadline_at||t.updated_at});});(b.checkin_due_tasks||[]).forEach(function(t){rows.push({sev:'ack',label:'CHECK-IN',id:t.id,title:t.title,note:'check-in due from '+(t.claimed_by||t.pending_assignee||'?'),at:t.checkin_at||t.updated_at});});b.stale_tasks.forEach(function(t){rows.push({sev:'stale',label:'STALE',id:t.id,title:t.title,note:'holder '+(t.claimed_by||'?')+' went quiet',at:t.updated_at});});b.waiting_review.forEach(function(t){rows.push({sev:'review',label:'REVIEW',id:t.id,title:t.title,note:'needs a verifier to approve',at:t.updated_at});});b.waiting_acknowledgement.forEach(function(t){rows.push({sev:'ack',label:'ACK',id:t.id,title:t.title,note:'assigned to '+(t.pending_assignee||t.claimed_by||'?')+', not acknowledged',at:t.updated_at});});b.scope_conflicts.forEach(function(c){rows.push({sev:'conflict',label:'CONFLICT',id:c.task_id,title:c.title,note:'edit scope overlaps '+c.conflicts.map(function(x){return '#'+x.task_id;}).join(', '),at:0});});return rows;}",
  "function renderAttention(){var HEAD=document.getElementById('mainHead'),BODY=document.getElementById('mainBody'),FOOT=document.getElementById('mainFoot');var rows=attnRows(ui.state.cockpit.board);HEAD.innerHTML='<div class=\"view-head\"><div class=\"vt\">⚡ Attention <span class=\"vsub\">· what needs a human next</span></div><div class=\"vsub\" style=\"color:'+(rows.length?'var(--red)':'var(--soft)')+'\">'+rows.length+' items</div></div>';BODY.innerHTML='<div class=\"attnfull\">'+(rows.length?rows.map(function(r){return '<div class=\"afrow '+r.sev+'\" onclick=\"openTask('+r.id+')\"><div class=\"afsev\">'+r.label+'</div><div><strong>#'+r.id+' '+esc(r.title)+'</strong><p>'+esc(r.note)+'</p></div><div class=\"afat\">'+(r.at?ago(r.at):'')+'</div></div>';}).join(''):'<div class=\"empty\">Nothing needs attention in this scope. ✨</div>')+'</div>';FOOT.innerHTML='<span class=\"count\">'+rows.length+' attention items</span><span class=\"readonly\">read-only</span>';}",
  // right rail
  "function renderRight(){var m=ui.metrics||{daily:{tasks_created:[]},messages:[]};var b=ui.state.cockpit.board;var st=ui.state.stats;var h='';",
  "  var rows=attnRows(b).slice(0,4);h+='<div class=\"card\"><h3>Attention <span style=\"color:'+(st.attention?'var(--red)':'var(--soft)')+'\">'+st.attention+'</span></h3><div class=\"attn\">'+(rows.length?rows.map(function(r){return '<div class=\"attn-row '+r.sev+'\" onclick=\"openTask('+r.id+')\"><div class=\"sev\">'+r.label+'</div><div><strong>#'+r.id+'</strong><p>'+esc(r.note.slice(0,42))+'</p></div></div>';}).join(''):'<div class=\"empty\">clear ✨</div>')+'</div></div>';",
  // roster heatmap
  "  var teams={};(ui.state.agents||[]).forEach(function(a){var k='#'+(a.team||'none');(teams[k]=teams[k]||[]).push(a);});var hk='';for(var tn in teams){hk+='<div class=\"heat-row\"><div class=\"tname\">'+esc(tn)+'</div><div class=\"cells\">'+teams[tn].map(function(a){return '<div class=\"cell '+(a.presence==='stale'?'stale':a.status)+'\" title=\"'+esc(a.name)+'\"></div>';}).join('')+'</div></div>';}h+='<div class=\"card\"><h3>Roster · agent × status</h3><div class=\"heat\">'+(hk||'<div class=\"empty\">no agents</div>')+'</div><div class=\"legend\"><span><i style=\"background:var(--accent)\"></i>work</span><span><i style=\"background:var(--blue)\"></i>idle</span><span><i style=\"background:var(--purple)\"></i>review</span><span><i style=\"background:var(--red)\"></i>blocked</span><span><i style=\"background:var(--amber)\"></i>stale</span></div></div>';",
  // mini kanban
  "  var tasks=ui.state.tasks||[];var ml=[['Backlog',['backlog']],['Todo',['open']],['Doing',['claimed','working']],['Blocked',['blocked']],['Done',['completed','failed','canceled']]];h+='<div class=\"card\"><h3>Kanban</h3><div class=\"kmini\">'+ml.map(function(l){var cs=tasks.filter(function(t){return l[1].indexOf(t.state)>=0;});return '<div class=\"klane\"><div class=\"kt\"><span>'+l[0]+'</span><span>'+cs.length+'</span></div>'+(cs.length?cs.slice(0,4).map(function(c){return '<div class=\"kcard\" onclick=\"openTask('+c.id+')\"><span class=\"id\">#'+c.id+'</span> '+esc(c.title.slice(0,22))+'</div>';}).join(''):'<div style=\"font-size:9.5px;color:var(--soft)\">—</div>')+'</div>';}).join('')+'</div></div>';",
  // throughput
  "  var daily=(m.daily&&m.daily.tasks_created)||[];var mx=Math.max.apply(null,daily.concat([1]));h+='<div class=\"card\"><h3>Throughput · tasks/day ('+(m.daily?m.daily.days:0)+'d)</h3><div class=\"bars\">'+(daily.length?daily.map(function(v){return '<div class=\"bar\" style=\"height:'+(v/mx*100).toFixed(0)+'%\"></div>';}).join(''):'<div class=\"empty\">no tasks</div>')+'</div></div>';",
  // decisions + memory
  "  var decs=ui.state.decisions||[];var mems=ui.state.memories||[];h+='<div class=\"card\"><h3>Decisions</h3>'+(decs.length?decs.slice(0,4).map(function(d){return '<div class=\"dec\">'+esc(d.decision)+'<small>'+esc(d.by_agent||'')+(d.implemented?' · implemented':'')+'</small></div>';}).join(''):'<div class=\"empty\">none</div>')+'</div>';",
  "  if(mems.length)h+='<div class=\"card\"><h3>Pinned memory</h3>'+mems.slice(0,4).map(function(mm){return '<div class=\"dec\">['+esc(mm.kind)+'] '+esc(mm.content.slice(0,80))+'</div>';}).join('')+'</div>';",
  "  document.getElementById('right').innerHTML=h;}",
  // view item clicks + boot
  "function hashParams(){return new URLSearchParams(location.hash.replace(/^#/,''));}",
  attemptDrawerScript,
  "function closeDrawer(){drawerVersion++;document.getElementById('drawer').classList.remove('open');var q=hashParams();if(q.has('task')){q.delete('task');history.replaceState(null,'','#'+q.toString());}}window.closeDrawer=closeDrawer;",
  "function openTask(id){var current=drawerTicket();var q=hashParams();q.set('task',String(id));history.replaceState(null,'','#'+q.toString());var d=document.getElementById('drawer');d.classList.add('open');d.innerHTML='<div class=\"drawer-bd\" onclick=\"closeDrawer()\"></div><div class=\"drawer-panel\"><div class=\"empty\">Loading task #'+id+'…</div></div>';api('/api/tasks/'+id).then(function(r){if(!current())return;if(r.error){d.innerHTML='<div class=\"drawer-bd\" onclick=\"closeDrawer()\"></div><div class=\"drawer-panel\"><div class=\"empty\">'+esc(r.error.message||'not found')+'</div></div>';return;}if(!r.task||r.task.id!==id){drawerError(current,'Unexpected task.');return;}renderTaskDetail(r,current);}).catch(function(e){drawerError(current,e.message);});}window.openTask=openTask;",
  "function renderTaskDetail(d,current){var t=d.task;ui._currentTask=t;var owner=t.claimed_by||t.pending_assignee||t.requested_by;var ev=(d.events||[]).slice().reverse();var tr=d.test_results||[];var th=(d.messages||[]).slice(-12);var H='';",
  "  H+='<div class=\"dk-head\"><span class=\"dk-close\" onclick=\"closeDrawer()\">✕ close</span><span class=\"dk-id\">#'+t.id+' · '+esc(kanbanColumn(t))+' ('+esc(t.state)+')</span><div class=\"dk-title\">'+esc(t.title)+'</div><div class=\"dk-meta\"><span class=\"mtag\">'+esc(t.mode||'task')+'</span><span class=\"mtag\">phase: '+esc(t.phase||'—')+'</span>'+(t.milestone?'<span class=\"mtag\">milestone: '+esc(t.milestone)+'</span>':'')+(t.review_required?'<span class=\"kpill review\">review: '+esc(t.review_state)+'</span>':'')+(t.stale?'<span class=\"kpill\" style=\"color:var(--amber);border-color:rgba(244,192,106,.4)\">stale</span>':'')+'<button class=\"promptbtn\" onclick=\"copyTaskPrompt(this)\" title=\"Copy a ready-to-paste prompt for an AI agent to handle this task\">Copy agent prompt</button></div></div><div class=\"dk-body\">';",
  "  H+='<dl class=\"dl\"><dt>owner</dt><dd>'+esc(owner||'-')+'</dd><dt>requested by</dt><dd>'+esc(t.requested_by)+'</dd><dt>project</dt><dd>'+esc(t.project||'—')+'</dd><dt>team</dt><dd>#'+esc(t.team||'none')+'</dd><dt>ack</dt><dd>'+(t.ack_required?(t.acknowledged_at?'acknowledged'+(t.acknowledged_by?' by '+esc(t.acknowledged_by):''):'pending'):'not required')+'</dd><dt>review</dt><dd>'+(t.review_required?esc(t.review_state)+(t.reviewed_by?' by '+esc(t.reviewed_by):''):'not required')+'</dd><dt>edit scope</dt><dd>'+esc((t.edit_scope||[]).join(', ')||'—')+'</dd><dt>updated</dt><dd>'+ago(t.updated_at)+' ago</dd></dl>';",
  "  if(t.description)H+='<div><div class=\"dsec\">Description</div><div class=\"dec\">'+esc(t.description)+'</div></div>';",
  "  if(t.result)H+='<div><div class=\"dsec\">Result</div><div class=\"dec\">'+esc(t.result)+'</div></div>';",
  "  H+='<div><div class=\"dsec\">Events ('+ev.length+')</div>'+(ev.length?'<div class=\"tlfeed\" style=\"padding:0\">'+ev.map(function(e){return '<div class=\"tlitem\"><div class=\"td task_event\"></div><div><div class=\"tx\">'+esc(e.by_agent)+' · '+esc(e.event_type)+(e.phase?' → '+esc(e.phase):'')+'</div><div class=\"tx\" style=\"color:var(--muted)\">'+esc(e.message)+'</div><div class=\"tts\">'+fmtTime(e.created_at)+'</div></div></div>';}).join('')+'</div>':'<div class=\"empty\">no events</div>')+'</div>';",
  "  if(tr.length)H+='<div><div class=\"dsec\">Test results</div>'+tr.map(function(r){return '<div class=\"dec\"><span style=\"color:'+(r.status==='passed'?'var(--green)':r.status==='failed'?'var(--red)':'var(--soft)')+'\">['+esc(r.status)+']</span> '+esc(r.command)+(r.output_summary?' — '+esc(r.output_summary):'')+'</div>';}).join('')+'</div>';",
  "  H+='<div><div class=\"dsec\">Thread ('+(d.messages||[]).length+')</div>'+(th.length?th.map(function(m){return '<div class=\"dmsg\"><div class=\"dmsg-h\">'+esc(m.from_agent)+' → '+esc(m.to_agent)+' · '+esc(m.kind)+'</div><div class=\"dmsg-b\">'+esc((m.content||'').slice(0,800))+'</div>'+workPreviewHtml(m)+'</div>';}).join(''):'<div class=\"empty\">no thread</div>')+'</div>';",
  "  H+='<details id=\"workAttempts\" class=\"dsec\"></details></div>';document.getElementById('drawer').innerHTML='<div class=\"drawer-bd\" onclick=\"closeDrawer()\"></div><div class=\"drawer-panel\">'+H+'</div>';mountWorkAttempts(t,current);}",
  "function openThread(rootId){var current=drawerTicket();var d=document.getElementById('drawer');d.classList.add('open');d.innerHTML='<div class=\"drawer-bd\" onclick=\"closeDrawer()\"></div><div class=\"drawer-panel\"><div class=\"empty\">Loading thread…</div></div>';api('/api/thread?root='+rootId).then(function(r){if(!current())return;if(r.error){d.innerHTML='<div class=\"drawer-bd\" onclick=\"closeDrawer()\"></div><div class=\"drawer-panel\"><div class=\"empty\">'+esc(r.error.message||'not found')+'</div></div>';return;}renderThreadDrawer(r);}).catch(function(e){drawerError(current,e.message);});}window.openThread=openThread;",
  "function threadMsgHtml(m,isRoot){var av=ava(m.from_agent);return '<div class=\"grp\"><div class=\"ava '+(av.online?'online':'')+'\" style=\"background:'+av.grad+'\">'+esc(av.ini)+'</div><div class=\"col\"><div class=\"head\"><span class=\"nm\">'+esc(m.from_agent)+'</span><span class=\"role\">'+esc(m.kind)+'</span><span class=\"tm\">'+fmtTime(m.created_at)+'</span></div><div class=\"bub '+(isRoot?'msg':'reply')+'\"><div class=\"bub-text\">'+md(m.content||'')+'</div>'+workPreviewHtml(m)+'<div class=\"id\">#'+m.id+' → '+esc(m.to_agent)+'</div></div></div></div>';}",
  "function renderThreadDrawer(r){var root=r.root;var H='';H+='<div class=\"dk-head\"><span class=\"dk-close\" onclick=\"closeDrawer()\">✕ close</span><span class=\"dk-id\">thread · rooted at #'+root.id+'</span><div class=\"dk-title\">'+r.count+' '+(r.count===1?'reply':'replies')+'</div></div><div class=\"dk-body\">';H+='<div class=\"dsec\">Root message</div>'+threadMsgHtml(root,true);H+='<div class=\"dsec\">Replies</div>'+(r.replies.length?r.replies.map(function(m){return threadMsgHtml(m,false);}).join(''):'<div class=\"empty\">no replies yet</div>');H+='</div>';document.getElementById('drawer').innerHTML='<div class=\"drawer-bd\" onclick=\"closeDrawer()\"></div><div class=\"drawer-panel\">'+H+'</div>';}",
  // command palette (Cmd/Ctrl+K): jump to any view, project, team, agent, or task
  "function palItems(q){q=(q||'').toLowerCase();var items=[];['attention','kanban','activity','people','chat','knowledge','git'].forEach(function(v){items.push({k:'view',t:v.charAt(0).toUpperCase()+v.slice(1)+' view',h:'',run:function(){setView(v);}});});",
  "  (ui.scopes&&ui.scopes.projects||[]).forEach(function(p){var pk=projKey(p.project);items.push({k:'project',t:projDisplay(pk),h:p.agents_online+'/'+p.agents_total+' online',run:function(){ui.sel.project=pk;ui.sel.team=null;ui.sel.view='attention';afterSel();}});(p.teams||[]).forEach(function(t){var tk=t.team===null?'__null__':t.team;items.push({k:'team',t:projDisplay(pk)+' / #'+(t.team===null?'unteamed':t.team),h:t.attention?t.attention+' attn':'',run:function(){pickTeam(pk,tk);}});});});",
  "  (ui.state&&ui.state.agents||[]).forEach(function(a){items.push({k:'agent',t:a.name,h:a.status+(a.listening?' · listening':''),run:function(){setView('people');}});});",
  "  (ui.state&&ui.state.tasks||[]).forEach(function(t){items.push({k:'task',t:'#'+t.id+' '+t.title,h:t.state,run:function(){openTask(t.id);}});});",
  "  if(!q)return items.slice(0,14);return items.filter(function(it){return it.t.toLowerCase().indexOf(q)>=0;}).slice(0,14);}",
  "function renderPal(){var inp=document.getElementById('palIn');ui._palItems=palItems(inp?inp.value:'');if(!ui._palIdx||ui._palIdx>=ui._palItems.length)ui._palIdx=0;document.getElementById('palList').innerHTML=ui._palItems.length?ui._palItems.map(function(it,i){return '<div class=\"pal-row '+(i===ui._palIdx?'active':'')+'\" onclick=\"palExec('+i+')\"><span class=\"pk\">'+it.k+'</span><span class=\"pt\">'+esc(it.t)+'</span><span class=\"ph\">'+esc(it.h||'')+'</span></div>';}).join(''):'<div class=\"pal-empty\">no matches</div>';}",
  "function palExec(i){var it=ui._palItems&&ui._palItems[i];closePal();if(it)it.run();}window.palExec=palExec;",
  "function palKey(e){if(e.key==='ArrowDown'){ui._palIdx=Math.min((ui._palItems||[]).length-1,(ui._palIdx||0)+1);renderPal();e.preventDefault();}else if(e.key==='ArrowUp'){ui._palIdx=Math.max(0,(ui._palIdx||0)-1);renderPal();e.preventDefault();}else if(e.key==='Enter'){palExec(ui._palIdx||0);e.preventDefault();}else{ui._palIdx=0;}}",
  "function openPal(){var p=document.getElementById('pal');p.classList.add('open');p.innerHTML='<div class=\"pal-bd\" onclick=\"closePal()\"></div><div class=\"pal-panel\"><input id=\"palIn\" placeholder=\"Jump to view, project, team, agent, or task…\" autocomplete=\"off\"/><div class=\"pal-list\" id=\"palList\"></div></div>';ui._palIdx=0;var inp=document.getElementById('palIn');inp.addEventListener('input',renderPal);inp.addEventListener('keydown',palKey);inp.focus();renderPal();}",
  "function closePal(){document.getElementById('pal').classList.remove('open');}window.closePal=closePal;window.openPal=openPal;",
  "document.addEventListener('keydown',function(e){if(document.getElementById('workDialog').open)return;if(e.key==='Escape'){closeDrawer();closePal();}if((e.metaKey||e.ctrlKey)&&(e.key==='k'||e.key==='K')){e.preventDefault();openPal();}});",
  "(function(){var ck=document.getElementById('cmdkBtn');if(ck)ck.onclick=openPal;})();",
  "document.querySelectorAll('.viewitem[data-view]').forEach(function(it){it.onclick=function(){setView(it.dataset.view);};});",
  "window.addEventListener('hashchange',function(){readHash();var id=ui._deepTask;closeDrawer();render();tick();if(id){openTask(id);ui._deepTask=null;}});",
  "(function(){var mb=document.getElementById('mainBody');if(mb)mb.addEventListener('scroll',function(){ui.chat.atBottom=(mb.scrollHeight-mb.scrollTop-mb.clientHeight)<80;});})();",
  contextClientJs(),
  receiverCheckClientJs(),
  "readHash();syncPlan();Promise.resolve(tick()).then(function(){if(ui._deepTask){openTask(ui._deepTask);ui._deepTask=null;}});setInterval(tick,3000);",
].join("\n");
