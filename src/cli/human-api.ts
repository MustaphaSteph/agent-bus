/**
 * Local dashboard contract (all paths under /api/human/).
 * GET header x-agent-bus-ui: read. POST JSON with x-agent-bus-ui: <write_token>.
 * GET form -> {write_token, human:"human:local-ui", max_attachment_bytes:5242880, max_attachments:4}
 * Every POST includes {project:string|null, team:string|null, request_id:string}
 * (exact scope, no "*"; use crypto.randomUUID() once per action, reuse on retry).
 * POST send + {content:string, to?:string[], broadcast?:boolean, reply_to?:number,
 *              attachments?:{name:string, data_base64:string}[]} -> {messages:Message[]}
 * Union of exact-scope to, @mentions and optional broadcast. Replies default to the
 * other participant. For files only, send content:"". Raw base64, no data: prefix,
 * 5 MiB total. Preview and full messages include attachments?:{id:string,name:string,
 * size:number,url:string}[]. Fetch url with read header and download blob by name;
 * never inline/render untrusted bytes. Render name as text.
 * POST tasks + {title:string,description?:string,state?:"open"|"backlog",
 *               priority?:number,assignee?:string,source_message_id?:number} -> {task:Task} (assignee only for open)
 * POST assign + {task_id:number,assignee:string} -> {task:Task}
 * POST promote + {task_id:number} -> {task:Task}
 * Omit unused optional fields. Errors: non-2xx {error:{code:string,message:string}}.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { HUMAN_ATTACHMENT_BYTES, HUMAN_ATTACHMENT_COUNT, readLocalAttachment, writeAsLocalHuman } from "../bus.js";
import { LOCAL_GOAL_OPERATOR } from "../core/goal-status.js";
import { BusError } from "../util/errors.js";

async function readInput(req: IncomingMessage, limit: number) {
  const chunks: Buffer[] = [];
  let size = 0;
  // Keep the socket available to return 413 even for chunked requests.
  for await (const chunk of req.iterator({destroyOnReturn:false})) {
    size += chunk.length;
    if (size > limit) {
      req.resume();
      return {tooLarge:true} as const;
    }
    chunks.push(chunk);
  }
  try {
    const input: unknown = JSON.parse(new TextDecoder("utf-8", {fatal:true}).decode(Buffer.concat(chunks)));
    return {tooLarge:false, input} as const;
  } catch {
    throw new BusError("INVALID_INPUT", "Expected JSON.");
  }
}

// The UI router enforces the loopback Host, peer and Origin via localGoalRequestAllowed.
export async function handleHumanApi(req: IncomingMessage, res: ServerResponse, url: URL, writeToken: string): Promise<void> {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  const json = (status: number, body: unknown) => {
    res.writeHead(status, {"Content-Type":"application/json; charset=utf-8"});
    res.end(JSON.stringify(body));
  };
  const error = (status:number, code:string, message:string) => json(status, {error:{code,message}});
  const file = /^\/api\/human\/attachments\/([a-f0-9-]{36})$/.exec(url.pathname);
  const action = /^\/api\/human\/(send|tasks|assign|promote)$/.exec(url.pathname)?.[1];
  if (!action && !file && url.pathname !== "/api/human/form") return error(404,"NOT_FOUND","Unknown route.");
  const method = action ? "POST" : "GET";
  if (req.method !== method) {
    res.setHeader("Allow", method);
    return error(405,"METHOD_NOT_ALLOWED","Use " + method + ".");
  }
  if (!writeToken || req.headers["x-agent-bus-ui"] !== (action ? writeToken : "read"))
    return error(403,"FORBIDDEN","Local UI required.");
  try {
    if (file) {
      const data = readLocalAttachment(file[1]!);
      if (!data) return error(404,"NOT_FOUND","Attachment not found.");
      const name = encodeURIComponent(data.name).replace(/['()*]/g,c => "%" + c.charCodeAt(0).toString(16));
      res.writeHead(200, {
        "Content-Type":"application/octet-stream",
        "Content-Disposition":"attachment; filename=\"download\"; filename*=UTF-8''" + name,
        "Content-Length":data.bytes.length,
      });
      res.end(data.bytes);
      return;
    }
    if (!action) return json(200, {
      write_token:writeToken, human:LOCAL_GOAL_OPERATOR,
      max_attachment_bytes:HUMAN_ATTACHMENT_BYTES, max_attachments:HUMAN_ATTACHMENT_COUNT,
    });
    if (req.headers["content-type"]?.split(";",1)[0]?.trim().toLowerCase() !== "application/json")
      return error(415,"INVALID_INPUT","Expected application/json.");
    const body = await readInput(req, action === "send" ? 8 * 1024 * 1024 : 512 * 1024);
    if (body.tooLarge) return error(413,"INVALID_INPUT","Request too large.");
    json(200,writeAsLocalHuman(action,body.input));
  } catch (err) {
    if (err instanceof BusError) {
      const status = err.code.endsWith("_NOT_FOUND") ? 404 :
        err.code === "INVALID_INPUT" || err.code === "UNKNOWN_AGENT" ? 400 : 409;
      return error(status,err.code,err.message);
    }
    error(500,"UI_ERROR","Dashboard request failed.");
  }
}
