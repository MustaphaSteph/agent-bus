import { existsSync, readFileSync, writeFileSync, renameSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { CloudRequestError, listenCloud } from "./cloud-listen.js";
import { join, resolve } from "node:path";
import { Command } from "commander";
import kleur from "kleur";
import { busDir } from "../util/paths.js";
import { registerCloudWakeCommands } from "./wake/cloud.js";
import { verifySetup } from "./setup.js";
import { registerCloudContextCommands } from "./cloud-context.js";

type WorkspaceRole = "owner" | "manager" | "agent" | "viewer";

interface CloudConfig {
  hosts?: Record<string, { cookie?: string }>;
}

interface CloudOptions {
  host?: string;
}

interface CloudHealthBody {
  ok?: boolean;
  service?: string;
  env?: string;
  d1?: {
    ok?: boolean;
    error?: string;
  };
  tools?: {
    total?: number;
    implemented?: number;
    missing?: string[];
  };
}

interface CloudToolStatus {
  name: string;
  implemented?: boolean;
}

interface CloudWorkspaceSummary {
  slug: string;
  name: string;
  role?: string;
}

interface CloudWorkspaceMember {
  user_id: string;
  email: string;
  name: string | null;
  role: WorkspaceRole;
  created_at?: number;
}

const DEFAULT_HOST = "http://localhost:8787";

function configPath(): string {
  return join(busDir(), "cloud.json");
}

function loadConfig(): CloudConfig {
  const path = configPath();
  if (!existsSync(path)) return {};
  return JSON.parse(readFileSync(path, "utf8")) as CloudConfig;
}

function saveConfig(config: CloudConfig): void {
  writeFileSync(configPath(), `${JSON.stringify(config, null, 2)}\n`);
}

function normalizeHost(host?: string): string {
  return (host ?? process.env.AGENT_BUS_CLOUD_HOST ?? DEFAULT_HOST).replace(/\/+$/, "");
}

function cookieForHost(host: string): string | undefined {
  return loadConfig().hosts?.[host]?.cookie;
}

function saveCookie(host: string, setCookie: string | null): void {
  if (!setCookie) throw new Error("cloud response did not set a session cookie");
  const cookie = setCookie.split(";")[0];
  const config = loadConfig();
  config.hosts ??= {};
  config.hosts[host] = { ...config.hosts[host], cookie };
  saveConfig(config);
}

function clearCookie(host: string): void {
  const config = loadConfig();
  if (config.hosts?.[host]) {
    delete config.hosts[host].cookie;
    saveConfig(config);
  }
}

async function parseResponse(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return { text };
  }
}

function errorMessage(body: unknown, fallback: string): string {
  if (typeof body === "object" && body !== null) {
    const maybe = body as { error?: { message?: unknown }; message?: unknown };
    if (typeof maybe.error?.message === "string") return maybe.error.message;
    if (typeof maybe.message === "string") return maybe.message;
  }
  return fallback;
}

async function request(host: string, path: string, init: RequestInit = {}, cookie?: string): Promise<unknown> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has("content-type")) headers.set("content-type", "application/json");
  if (cookie) headers.set("cookie", cookie);
  const response = await fetch(`${host}${path}`, { ...init, headers });
  const body = await parseResponse(response);
  if (!response.ok) throw new Error(errorMessage(body, `${response.status} ${response.statusText}`));
  return body;
}

function requireCookie(host: string): string {
  const cookie = cookieForHost(host);
  if (!cookie) throw new Error(`not logged in for ${host}; run agent-bus cloud login --host ${host}`);
  return cookie;
}

// Workspace actions require the operator's saved session, never an agent credential.
export async function cloudAutonomy(host: string, workspace: string, input: Record<string,unknown>) {
  const url = new URL(host);
  if(url.origin!==host.replace(/\/$/,"") || url.protocol!=="https:" || !/^[a-zA-Z0-9_-]+$/.test(workspace))
    throw new Error("Use a bare HTTPS host and workspace slug.");
  const res = await fetch(url.origin+"/api/workspaces/"+workspace+"/autonomy",{
    method:"POST", redirect:"error",signal:AbortSignal.timeout(20000),
    headers:{"content-type":"application/json",cookie:requireCookie(url.origin),origin:url.origin},
    body:JSON.stringify(input)
  });
  const data = await parseResponse(res) as {ok?:boolean; result?:unknown};
  if(!res.ok || !data?.ok)throw new Error(errorMessage(data,"Cloud autonomy request failed."));
  return data.result;
}

function printJson(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}

function mcpUrl(host: string, workspace: string): string {
  return `${host}/mcp/${encodeURIComponent(workspace)}`;
}

function printMcpConfig(host: string, workspace: string, token?: string): void {
  const url = mcpUrl(host, workspace);
  console.log(`MCP URL: ${url}`);
  if (token) {
    console.log("");
    printJson({
      mcpServers: {
        "agent-bus-cloud": {
          type: "http",
          url,
          headers: {
            Authorization: `Bearer ${token}`,
          },
        },
      },
    });
  }
}

async function tokenTest(host: string, workspaceSlug: string, token: string): Promise<unknown> {
  return mcpJsonCall(host, workspaceSlug, token, "cloud_workspace", {});
}

export async function mcpJsonCall(host: string, workspaceSlug: string, token: string, tool: string, input: unknown, signal?: AbortSignal): Promise<unknown> {
  const response = await fetch(`${mcpUrl(host, workspaceSlug)}?json=1${tool === "inbox" && signal ? "&stream=1" : ""}`, {
    method: "POST",
    redirect: "error",
    signal,
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ tool, input }),
  });
  const body = await parseResponse(response);
  if (!response.ok) {
    if (tool === "update_task" && response.status === 409 && (body as {error?: {code?: unknown}} | null)?.error?.code === "ATTEMPT_NOT_READY")
      throw new Error("ATTEMPT_NOT_READY (HTTP 409): inspect work_attempts and resolve outstanding work before completing the task.");
    throw new CloudRequestError(response.status);
  }
  if (typeof body === "object" && body !== null) {
    const failure = body as { isError?: boolean; error?: { status?: number } };
    if (failure.isError) throw new CloudRequestError(failure.error?.status ?? 500);
    const content = (body as { content?: Array<{ text?: unknown }> }).content;
    const text = content?.[0]?.text;
    if (typeof text === "string") {
      try {
        return JSON.parse(text) as unknown;
      } catch {
        return body;
      }
    }
  }
  return body;
}

function rpcResult(body: unknown): unknown {
  if (typeof body === "object" && body !== null && "result" in body) return (body as { result?: unknown }).result;
  return body;
}

function asRows(body: unknown, key: string): unknown[] {
  const result = rpcResult(body);
  if (Array.isArray(result)) return result;
  if (typeof result === "object" && result !== null) {
    const rows = (result as Record<string, unknown>)[key];
    if (Array.isArray(rows)) return rows;
  }
  return [];
}

function parseRole(value: string): WorkspaceRole {
  if (value === "owner" || value === "manager" || value === "agent" || value === "viewer") return value;
  throw new Error("role must be owner, manager, agent, or viewer");
}

export function registerCloudCommands(program: Command): void {
  const cloud = program
    .command("cloud")
    .description("Agent Bus Cloud setup helpers for the hosted Worker dashboard and remote MCP endpoint")
    .option("--host <url>", "Agent Bus Cloud host", DEFAULT_HOST);

  registerCloudWakeCommands(cloud, () => normalizeHost(cloud.opts<CloudOptions>().host), mcpJsonCall);
  registerCloudContextCommands(cloud, () => normalizeHost(cloud.opts<CloudOptions>().host), mcpJsonCall);

  cloud.command("listen <workspace>")
    .description("Keep a Cloud inbox open; run a trusted handler before acknowledgement (not a model wake-up)")
    .requiredOption("--agent <name>", "already registered Cloud agent")
    .requiredOption("--handler <executable>", "trusted executable: receives one JSON message on stdin; exit 0 only after handling")
    .option("--handler-arg <value...>", "arguments for the handler (no shell expansion)")
    .option("--team <name>", "optional team scope")
    .option("--project <name>", "optional project scope")
    .option("--poll-wait <seconds>", "server wait, 1..110 seconds; choose below the client/proxy timeout", "25")
    .action(async (workspace: string, opts: { agent: string; handler: string; handlerArg?: string[]; team?: string; project?: string; pollWait: string }) => {
      const host = normalizeHost(cloud.opts<CloudOptions>().host);
      const token = process.env.AGENT_BUS_CLOUD_TOKEN;
      if (!token) throw new Error("Set AGENT_BUS_CLOUD_TOKEN securely in the environment; do not pass it as an argument.");
      if (!/^[a-zA-Z0-9_.-]{1,64}$/.test(opts.agent)) throw new Error("Invalid agent name");
      const pollWaitS = Number(opts.pollWait);
      if (!Number.isFinite(pollWaitS) || pollWaitS < 1 || pollWaitS > 110) throw new Error("--poll-wait must be between 1 and 110 seconds");
      await mcpJsonCall(host, workspace, token, "cloud_workspace", { expected_workspace: workspace });
      const identity = JSON.stringify([host, workspace, opts.agent, opts.team ?? null, opts.project ?? null]);
      const dir = join(busDir(), "cloud-listeners");
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const checkpoint = join(dir, createHash("sha256").update(identity).digest("hex") + ".json");
      const saved = existsSync(checkpoint) ? JSON.parse(readFileSync(checkpoint, "utf8")) as { cursor: number } : { cursor: 0 };
      if (!Number.isSafeInteger(saved.cursor) || saved.cursor < 0) throw new Error("Invalid listener checkpoint; inspect before restarting.");
      const controller = new AbortController();
      const stop = () => controller.abort();
      process.once("SIGINT", stop); process.once("SIGTERM", stop);
      try {
        await listenCloud({
          agent: opts.agent, scope: { team: opts.team, project: opts.project }, cursor: saved.cursor, signal: controller.signal, pollWaitS,
          call: (tool, input, signal) => mcpJsonCall(host, workspace, token, tool, input, signal),
          saveCursor: cursor => {
            const temporary = checkpoint + `.${process.pid}.tmp`;
            writeFileSync(temporary, JSON.stringify({ cursor }), { mode: 0o600 });
            renameSync(temporary, checkpoint);
          },
          status: state => console.error(`${new Date().toISOString()} ${state}`),
          handle: (message, signal) => new Promise<void>((resolve, reject) => {
            signal.throwIfAborted();
            const child = spawn(opts.handler, opts.handlerArg ?? [], { shell: false, stdio: ["pipe", "inherit", "inherit"] });
            const stopChild = () => { child.kill("SIGKILL"); };
            signal.addEventListener("abort", stopChild, { once: true });
            child.on("error", reject);
            child.stdin.on("error", () => { /* Exit status determines whether handling succeeded. */ });
            child.on("close", code => {
              signal.removeEventListener("abort", stopChild);
              if (code === 0 && !signal.aborted) resolve();
              else reject(new Error("Handler failed; message left unacknowledged"));
            });
            child.stdin.end(JSON.stringify(message) + "\n");
          }),
        });
      } finally { process.removeListener("SIGINT", stop); process.removeListener("SIGTERM", stop); }
    });

  cloud
    .command("signup")
    .description("Create a dashboard account and save the session cookie locally")
    .requiredOption("--email <email>", "account email")
    .requiredOption("--password <password>", "account password")
    .option("--name <name>", "display name")
    .action(async (opts: { email: string; password: string; name?: string }) => {
      const host = normalizeHost(cloud.opts<CloudOptions>().host);
      const response = await fetch(`${host}/api/auth/signup`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: opts.email, password: opts.password, name: opts.name }),
      });
      const body = await parseResponse(response);
      if (!response.ok) throw new Error(errorMessage(body, "signup failed"));
      saveCookie(host, response.headers.get("set-cookie"));
      console.log(`${kleur.green("signed up")} ${opts.email}`);
      console.log(`host: ${host}`);
    });

  cloud
    .command("login")
    .description("Log in to the dashboard API and save the session cookie locally")
    .requiredOption("--email <email>", "account email")
    .requiredOption("--password <password>", "account password")
    .action(async (opts: { email: string; password: string }) => {
      const host = normalizeHost(cloud.opts<CloudOptions>().host);
      const response = await fetch(`${host}/api/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: opts.email, password: opts.password }),
      });
      const body = await parseResponse(response);
      if (!response.ok) throw new Error(errorMessage(body, "login failed"));
      saveCookie(host, response.headers.get("set-cookie"));
      console.log(`${kleur.green("logged in")} ${opts.email}`);
      console.log(`host: ${host}`);
    });

  cloud
    .command("logout")
    .description("Forget the saved cloud session cookie for a host")
    .action(() => {
      const host = normalizeHost(cloud.opts<CloudOptions>().host);
      clearCookie(host);
      console.log(`${kleur.green("logged out")} ${host}`);
    });

  cloud
    .command("health")
    .description("Check an Agent Bus Cloud host and its published cloud tool surface")
    .option("--json", "print raw JSON")
    .action(async (opts: { json?: boolean }) => {
      const host = normalizeHost(cloud.opts<CloudOptions>().host);
      const health = await request(host, "/api/health") as CloudHealthBody;
      const toolsBody = await request(host, "/api/tools") as { tools?: CloudToolStatus[] };
      const tools = toolsBody.tools ?? [];
      const implemented = tools.filter((tool) => tool.implemented !== false).length;
      const missing = health.tools?.missing ?? tools.filter((tool) => tool.implemented === false).map((tool) => tool.name);
      const body = {
        host,
        health,
        tools: {
          total: health.tools?.total ?? tools.length,
          implemented: health.tools?.implemented ?? implemented,
          missing,
        },
      };
      if (opts.json) return printJson(body);
      const total = body.tools.total;
      const implementedCount = body.tools.implemented;
      const ok = health.ok === true && health.d1?.ok !== false && missing.length === 0 && total > 0;
      console.log(`${ok ? kleur.green("healthy") : kleur.yellow("check")} ${host}`);
      console.log(`service: ${health.service ?? "unknown"}`);
      console.log(`env: ${health.env ?? "unknown"}`);
      console.log(`d1: ${health.d1?.ok === false ? kleur.yellow("failed") : "ok"}`);
      if (health.d1?.ok === false && health.d1.error) console.log(`${kleur.yellow("d1 error:")} ${health.d1.error}`);
      console.log(`tools: ${implementedCount}/${total} implemented`);
      if (missing.length > 0) console.log(`${kleur.yellow("missing:")} ${missing.join(", ")}`);
    });

  // Kept so 0.43.0 scripts get a clear answer instead of "unknown command". Server deployment
  // checks belong to the private Cloud service repository, not this public client.
  cloud
    .command("deploy-check")
    .description("Hosted service deployment checks moved to the Cloud service repository")
    .option("--dir <path>", "accepted for compatibility; ignored")
    .option("--json", "accepted for compatibility; ignored")
    .action(() => {
      console.error("deploy-check is not part of the public CLI. Use `agent-bus cloud health` to check a running host.");
      process.exitCode = 1;
    });

  cloud
    .command("workspaces")
    .description("List workspaces visible to the logged-in dashboard user")
    .option("--json", "print raw JSON")
    .action(async (opts: { json?: boolean }) => {
      const host = normalizeHost(cloud.opts<CloudOptions>().host);
      const body = await request(host, "/api/workspaces", {}, requireCookie(host)) as { workspaces?: Array<{ slug: string; name: string; role?: string }> };
      if (opts.json) return printJson(body);
      for (const workspace of body.workspaces ?? []) {
        console.log(`${kleur.bold(workspace.slug)} ${kleur.gray(workspace.name)} ${kleur.gray(workspace.role ?? "")}`);
      }
      if ((body.workspaces ?? []).length === 0) console.log(kleur.gray("(no workspaces)"));
    });

  cloud
    .command("bootstrap <workspace>")
    .description("Create or reuse a workspace, create an agent token, print MCP config, and verify the token")
    .option("--name <name>", "workspace display name")
    .option("--token-name <name>", "agent token name", "agent")
    .option("--role <role>", "owner, manager, agent, or viewer", "agent")
    .option("--no-token-test", "skip remote MCP token verification")
    .action(async (workspaceSlug: string, opts: { name?: string; tokenName: string; role: string; tokenTest?: boolean }) => {
      const host = normalizeHost(cloud.opts<CloudOptions>().host);
      const cookie = requireCookie(host);
      const role = parseRole(opts.role);
      await request(host, "/api/health");
      const workspacesBody = await request(host, "/api/workspaces", {}, cookie) as { workspaces?: CloudWorkspaceSummary[] };
      const existing = (workspacesBody.workspaces ?? []).find((workspaceRow) => workspaceRow.slug === workspaceSlug);
      if (existing) {
        console.log(`${kleur.green("using workspace")} ${workspaceSlug}`);
      } else {
        await request(host, "/api/workspaces", {
          method: "POST",
          body: JSON.stringify({ slug: workspaceSlug, name: opts.name ?? workspaceSlug }),
        }, cookie);
        console.log(`${kleur.green("created workspace")} ${workspaceSlug}`);
      }

      const body = await request(host, `/api/workspaces/${encodeURIComponent(workspaceSlug)}/tokens`, {
        method: "POST",
        body: JSON.stringify({ name: opts.tokenName, role }),
      }, cookie) as { token?: { id: string; token: string } };
      if (!body.token?.token) throw new Error("cloud did not return a token");
      console.log(`${kleur.green("created token")} ${body.token.id}`);
      printMcpConfig(host, workspaceSlug, body.token.token);
      if (opts.tokenTest !== false) {
        await tokenTest(host, workspaceSlug, body.token.token);
        console.log(`${kleur.green("token test: ok")} ${workspaceSlug}`);
      }
    });

  const workspace = cloud.command("workspace").description("Manage hosted workspaces");
  workspace
    .command("create <slug>")
    .description("Create a hosted workspace")
    .option("--name <name>", "workspace display name")
    .action(async (slug: string, opts: { name?: string }) => {
      const host = normalizeHost(cloud.opts<CloudOptions>().host);
      const body = await request(host, "/api/workspaces", {
        method: "POST",
        body: JSON.stringify({ slug, name: opts.name ?? slug }),
      }, requireCookie(host)) as { workspace?: { slug: string; name: string } };
      console.log(`${kleur.green("created")} ${body.workspace?.slug ?? slug}`);
      printMcpConfig(host, slug);
    });

  const tokens = cloud.command("tokens").description("Manage workspace agent tokens");
  tokens
    .command("list <workspace>")
    .description("List tokens for a workspace")
    .option("--json", "print raw JSON")
    .action(async (workspaceSlug: string, opts: { json?: boolean }) => {
      const host = normalizeHost(cloud.opts<CloudOptions>().host);
      const body = await request(host, `/api/workspaces/${encodeURIComponent(workspaceSlug)}/tokens`, {}, requireCookie(host)) as { tokens?: Array<{ id: string; name: string; role: string; last_used_at?: number | null }> };
      if (opts.json) return printJson(body);
      for (const token of body.tokens ?? []) {
        const used = token.last_used_at ? new Date(token.last_used_at).toISOString() : "never";
        console.log(`${kleur.bold(token.id)} ${token.name} ${kleur.gray(token.role)} ${kleur.gray(`last_used=${used}`)}`);
      }
      if ((body.tokens ?? []).length === 0) console.log(kleur.gray("(no tokens)"));
    });

  tokens
    .command("create <workspace>")
    .description("Create an agent token and print remote MCP config")
    .requiredOption("--name <name>", "token name")
    .option("--role <role>", "owner, manager, agent, or viewer", "agent")
    .action(async (workspaceSlug: string, opts: { name: string; role: string }) => {
      const host = normalizeHost(cloud.opts<CloudOptions>().host);
      const role = parseRole(opts.role);
      const body = await request(host, `/api/workspaces/${encodeURIComponent(workspaceSlug)}/tokens`, {
        method: "POST",
        body: JSON.stringify({ name: opts.name, role }),
      }, requireCookie(host)) as { token?: { id: string; token: string } };
      if (!body.token?.token) throw new Error("cloud did not return a token");
      console.log(`${kleur.green("created token")} ${body.token.id}`);
      printMcpConfig(host, workspaceSlug, body.token.token);
    });

  tokens
    .command("revoke <workspace> <token-id>")
    .description("Revoke an agent token")
    .action(async (workspaceSlug: string, tokenId: string) => {
      const host = normalizeHost(cloud.opts<CloudOptions>().host);
      await request(host, `/api/workspaces/${encodeURIComponent(workspaceSlug)}/tokens/${encodeURIComponent(tokenId)}`, {
        method: "DELETE",
      }, requireCookie(host));
      console.log(`${kleur.green("revoked")} ${tokenId}`);
    });

  const members = cloud.command("members").description("Manage dashboard users in a hosted workspace");
  members
    .command("list <workspace>")
    .description("List dashboard members for a workspace")
    .option("--json", "print raw JSON")
    .action(async (workspaceSlug: string, opts: { json?: boolean }) => {
      const host = normalizeHost(cloud.opts<CloudOptions>().host);
      const body = await request(host, `/api/workspaces/${encodeURIComponent(workspaceSlug)}/members`, {}, requireCookie(host)) as { members?: CloudWorkspaceMember[] };
      if (opts.json) return printJson(body);
      for (const member of body.members ?? []) {
        const name = member.name ? ` ${kleur.gray(member.name)}` : "";
        console.log(`${kleur.bold(member.email)} ${kleur.gray(member.role)} ${kleur.gray(member.user_id)}${name}`);
      }
      if ((body.members ?? []).length === 0) console.log(kleur.gray("(no members)"));
    });

  members
    .command("add <workspace>")
    .description("Add or update a dashboard member by email; the user must already have an Agent Bus Cloud account")
    .requiredOption("--email <email>", "member email")
    .option("--role <role>", "owner, manager, agent, or viewer", "viewer")
    .action(async (workspaceSlug: string, opts: { email: string; role: string }) => {
      const host = normalizeHost(cloud.opts<CloudOptions>().host);
      const role = parseRole(opts.role);
      const body = await request(host, `/api/workspaces/${encodeURIComponent(workspaceSlug)}/members`, {
        method: "POST",
        body: JSON.stringify({ email: opts.email, role }),
      }, requireCookie(host)) as { member?: CloudWorkspaceMember };
      console.log(`${kleur.green("member saved")} ${body.member?.email ?? opts.email} ${kleur.gray(body.member?.role ?? role)}`);
      if (body.member?.user_id) console.log(`user_id: ${body.member.user_id}`);
    });

  members
    .command("role <workspace> <user-id>")
    .description("Change a dashboard member role")
    .requiredOption("--role <role>", "owner, manager, agent, or viewer")
    .action(async (workspaceSlug: string, userId: string, opts: { role: string }) => {
      const host = normalizeHost(cloud.opts<CloudOptions>().host);
      const role = parseRole(opts.role);
      const body = await request(host, `/api/workspaces/${encodeURIComponent(workspaceSlug)}/members/${encodeURIComponent(userId)}`, {
        method: "PATCH",
        body: JSON.stringify({ role }),
      }, requireCookie(host)) as { updated?: boolean };
      console.log(`${body.updated ? kleur.green("updated") : kleur.yellow("not updated")} ${userId} ${kleur.gray(role)}`);
    });

  members
    .command("remove <workspace> <user-id>")
    .description("Remove a dashboard member from a workspace")
    .action(async (workspaceSlug: string, userId: string) => {
      const host = normalizeHost(cloud.opts<CloudOptions>().host);
      const body = await request(host, `/api/workspaces/${encodeURIComponent(workspaceSlug)}/members/${encodeURIComponent(userId)}`, {
        method: "DELETE",
      }, requireCookie(host)) as { removed?: boolean };
      console.log(`${body.removed ? kleur.green("removed") : kleur.yellow("not removed")} ${userId}`);
    });

  cloud
    .command("mcp-url <workspace>")
    .description("Print the remote MCP URL for a workspace")
    .action((workspaceSlug: string) => {
      const host = normalizeHost(cloud.opts<CloudOptions>().host);
      printMcpConfig(host, workspaceSlug);
    });

  cloud
    .command("mcp-config <workspace>")
    .description("Print a generic remote MCP config for a workspace token")
    .requiredOption("--token <token>", "agent bearer token")
    .action((workspaceSlug: string, opts: { token: string }) => {
      const host = normalizeHost(cloud.opts<CloudOptions>().host);
      printMcpConfig(host, workspaceSlug, opts.token);
    });

  cloud
    .command("doctor <workspace>")
    .description("Verify the workspace, write access and live MCP acknowledgement schema without changing settings")
    .action(async (workspace: string) => {
      const host = normalizeHost(cloud.opts<CloudOptions>().host);
      const token = process.env.AGENT_BUS_CLOUD_TOKEN;
      if (!token) throw new Error("Set AGENT_BUS_CLOUD_TOKEN securely in the environment.");
      const url = mcpUrl(host, workspace);
      const count = await verifySetup({ options: { mode: "cloud", clients: [], url, token }, entry: { url, headers: { Authorization: `Bearer ${token}` } } });
      console.log(`Verified workspace ${workspace}: ${count} live MCP tools, claim-token acknowledgement required.`);
      console.log("This checks the live server, not another app's cached tools. Refresh that connection if its ack schema lacks claim_token.");
      console.log("For a different workspace, use setup --mode cloud with its MCP URL, authorized token and a distinct --name. No client settings changed.");
    });

  cloud
    .command("token-test <workspace>")
    .description("Verify a bearer token can reach the workspace remote MCP endpoint")
    .requiredOption("--token <token>", "agent bearer token")
    .action(async (workspaceSlug: string, opts: { token: string }) => {
      const host = normalizeHost(cloud.opts<CloudOptions>().host);
      const body = await tokenTest(host, workspaceSlug, opts.token);
      printJson(body);
    });

  cloud
    .command("smoke <workspace>")
    .description("Run an end-to-end hosted MCP smoke test against a workspace token")
    .requiredOption("--token <token>", "agent bearer token")
    .option("--team <team>", "team name for the temporary smoke agents", "cloud-smoke")
    .option("--json", "print raw JSON")
    .action(async (workspaceSlug: string, opts: { token: string; team: string; json?: boolean }) => {
      const host = normalizeHost(cloud.opts<CloudOptions>().host);
      const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      const sender = `cloud-smoke-a-${suffix}`;
      const receiver = `cloud-smoke-b-${suffix}`;
      const taskTitle = `Cloud smoke task ${suffix}`;
      const message = `cloud smoke ${suffix}`;

      await tokenTest(host, workspaceSlug, opts.token);
      const registerSender = await mcpJsonCall(host, workspaceSlug, opts.token, "register", {
        name: sender,
        team: opts.team,
        capabilities: ["cloud-smoke"],
        replace: true,
      });
      const registerReceiver = await mcpJsonCall(host, workspaceSlug, opts.token, "register", {
        name: receiver,
        team: opts.team,
        capabilities: ["cloud-smoke"],
        replace: true,
      });
      const sent = await mcpJsonCall(host, workspaceSlug, opts.token, "send", {
        from: sender,
        to: receiver,
        message,
        team: opts.team,
      });
      const inboxBody = await mcpJsonCall(host, workspaceSlug, opts.token, "inbox", {
        agent: receiver,
        team: opts.team,
        wait_s: 1,
      });
      const inboxRows = asRows(inboxBody, "messages");
      const received = inboxRows.find((row) => typeof row === "object" && row !== null && (row as { content?: unknown }).content === message) as { id: number; claim_token?: string } | undefined;
      const delivered = received !== undefined;
      if (!delivered) throw new Error("cloud smoke message was not delivered through remote MCP");
      // This smoke handler has verified its own message. Older Cloud servers
      // auto-deliver; new servers require the receipt returned with the lease.
      if (received?.claim_token) {
        await mcpJsonCall(host, workspaceSlug, opts.token, "ack", {
          agent: receiver, message_id: received.id, claim_token: received.claim_token,
        });
      }

      const taskBody = await mcpJsonCall(host, workspaceSlug, opts.token, "create_task", {
        requested_by: sender,
        title: taskTitle,
        description: "Temporary cloud smoke task.",
        team: opts.team,
        mode: "investigate_only",
      });
      const tasksBody = await mcpJsonCall(host, workspaceSlug, opts.token, "list_tasks", {
        team: opts.team,
        all: true,
      });
      const taskRows = asRows(tasksBody, "tasks");
      const taskVisible = taskRows.some((row) => typeof row === "object" && row !== null && (row as { title?: unknown }).title === taskTitle);
      if (!taskVisible) throw new Error("cloud smoke task was not visible through remote MCP");

      const result = {
        ok: true,
        host,
        workspace: workspaceSlug,
        team: opts.team,
        agents: [sender, receiver],
        message_delivered: delivered,
        task_visible: taskVisible,
        register_sender: rpcResult(registerSender),
        register_receiver: rpcResult(registerReceiver),
        sent: rpcResult(sent),
        task: rpcResult(taskBody),
      };

      if (opts.json) return printJson(result);
      console.log(`${kleur.green("cloud smoke: ok")} ${workspaceSlug}`);
      console.log(`host: ${host}`);
      console.log(`team: ${opts.team}`);
      console.log(`agents: ${sender}, ${receiver}`);
      console.log("message: delivered");
      console.log("task: visible");
    });
}
