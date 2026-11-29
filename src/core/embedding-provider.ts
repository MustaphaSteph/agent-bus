import { request } from "node:http";
import { SEMANTIC_LIMITS, type EmbeddingDescriptor, type EmbeddingProvider } from "./semantic-retrieval.js";

export const EMBEDDING_PROTOCOL = "agent-bus-embeddings-v1";
export const EMBEDDING_PATH = "/v1/agent-bus/embeddings";

type ProviderErrorCode = "invalid_config" | "invalid_request" | "aborted" | "timeout" | "busy" |
  "request_too_large" | "response_too_large" | "invalid_response" | "descriptor_mismatch" | "http_error" | "connection_failed";

export class EmbeddingProviderError extends Error {
  constructor(readonly code: ProviderErrorCode) {
    super(`Local embedding provider: ${code}.`);
    this.name = "EmbeddingProviderError";
  }
}
function fail(code: ProviderErrorCode): never { throw new EmbeddingProviderError(code); }
const integer = (n: number, min: number, max: number) => Number.isSafeInteger(n) && n >= min && n <= max;
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const descriptorFields = ["provider", "model", "revision", "dimensions", "representation"] as const;

function copyDescriptor(value: unknown): EmbeddingDescriptor {
  if (!object(value) || Object.keys(value).length !== descriptorFields.length ||
      !descriptorFields.every(key => Object.hasOwn(value, key)) ||
      ![value.provider, value.model, value.revision, value.representation].every(v => typeof v === "string" &&
        v.length > 0 && v.length <= 256 && v.trim() && !/[\u0000-\u001f\u007f]/.test(v)) ||
      typeof value.dimensions !== "number" || !integer(value.dimensions, 1, SEMANTIC_LIMITS.dimensions)) fail("invalid_config");
  return { provider: value.provider as string, model: value.model as string, revision: value.revision as string,
    dimensions: value.dimensions, representation: value.representation as string };
}

export interface LoopbackEmbeddingOptions {
  /** Origin only, literal 127.0.0.1 or [::1], explicit port; never read from content. */
  endpoint: string;
  descriptor: EmbeddingDescriptor;
  timeout_ms?: number;
  max_request_bytes?: number;
  max_response_bytes?: number;
}

/** Construction validates configuration only. No environment reads, sockets or model starts. */
export function createLoopbackEmbeddingProvider(options: LoopbackEmbeddingOptions): EmbeddingProvider {
  if (!options || typeof options.endpoint !== "string") fail("invalid_config");
  const match = /^http:\/\/(127\.0\.0\.1|\[::1\]):([1-9]\d{0,4})\/?$/.exec(options.endpoint);
  if (!match || match[0] !== options.endpoint || !integer(Number(match[2]), 1, 65535)) fail("invalid_config");
  const hostname = match[1] === "[::1]" ? "::1" : "127.0.0.1", port = Number(match[2]);
  const descriptor = Object.freeze(copyDescriptor(options.descriptor));
  const timeout = options.timeout_ms ?? 5000;
  const maxRequest = options.max_request_bytes ?? 1_048_576, maxResponse = options.max_response_bytes ?? 4_194_304;
  if (!integer(timeout, 1, 30_000) || !integer(maxRequest, 128, 1_048_576) || !integer(maxResponse, 128, 8_388_608)) fail("invalid_config");
  let busy = false;

  return Object.freeze({ descriptor, async embed(input: Parameters<EmbeddingProvider["embed"]>[0]) {
    if (!input || !["document", "query"].includes(input.purpose) || !Array.isArray(input.texts) ||
        input.texts.length < 1 || input.texts.length > SEMANTIC_LIMITS.batch_size ||
        (input.purpose === "query" && input.texts.length !== 1) ||
        !input.signal || typeof input.signal.addEventListener !== "function") fail("invalid_request");
    let chars = 0;
    for (const text of input.texts) {
      if (typeof text !== "string" || !text.trim() || text.includes("\0") ||
          text.length > (input.purpose === "query" ? SEMANTIC_LIMITS.query_chars : SEMANTIC_LIMITS.text_chars)) fail("invalid_request");
      chars += text.length;
    }
    if (chars > SEMANTIC_LIMITS.batch_chars) fail("invalid_request");
    if (input.signal.aborted) fail("aborted");
    if (busy) fail("busy");
    const body = Buffer.from(JSON.stringify({ protocol: EMBEDDING_PROTOCOL, descriptor, purpose: input.purpose, texts: input.texts }));
    if (body.length > maxRequest) fail("request_too_large");
    busy = true;
    try {
      return await new Promise<readonly (readonly number[])[]>((resolve, reject) => {
        let settled = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const stop = (code: ProviderErrorCode) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          input.signal.removeEventListener("abort", abort);
          req.destroy();
          reject(new EmbeddingProviderError(code));
        };
        const abort = () => stop("aborted");
        // Native HTTP, literal IP and a fresh direct connection: no DNS/proxy/redirect resolution.
        const req = request({ hostname, port, family: hostname === "::1" ? 6 : 4,
          method: "POST", path: EMBEDDING_PATH, agent: false, maxHeaderSize: 8192,
          headers: { "content-type": "application/json", accept: "application/json", "content-length": body.length } }, res => {
          if (res.statusCode !== 200) { stop("http_error"); return; }
          if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(res.headers["content-type"] ?? "") ||
              (res.headers["content-encoding"] !== undefined && res.headers["content-encoding"] !== "identity")) {
            stop("invalid_response"); return;
          }
          const declared = res.headers["content-length"];
          if (declared !== undefined && (!/^\d+$/.test(declared) || !Number.isSafeInteger(Number(declared)))) {
            stop("invalid_response"); return;
          }
          if (declared !== undefined && Number(declared) > maxResponse) { stop("response_too_large"); return; }
          const chunks: Buffer[] = [];
          let received = 0;
          res.on("data", (chunk: Buffer) => {
            received += chunk.length;
            if (received > maxResponse) { stop("response_too_large"); return; }
            if (!settled) chunks.push(chunk);
          });
          res.on("error", () => stop("connection_failed"));
          res.on("aborted", () => stop("connection_failed"));
          res.on("end", () => {
            if (settled) return;
            let payload: unknown;
            try { payload = JSON.parse(Buffer.concat(chunks, received).toString("utf8")); }
            catch { stop("invalid_response"); return; }
            if (!object(payload) || payload.protocol !== EMBEDDING_PROTOCOL || !Array.isArray(payload.embeddings) ||
                Object.keys(payload).length !== 3) { stop("invalid_response"); return; }
            let actual: EmbeddingDescriptor;
            try { actual = copyDescriptor(payload.descriptor); }
            catch { stop("descriptor_mismatch"); return; }
            if (!descriptorFields.every(key => actual[key] === descriptor[key])) { stop("descriptor_mismatch"); return; }
            // Count, dimension, finite-number and norm checks belong to the consuming core.
            settled = true;
            clearTimeout(timer);
            input.signal.removeEventListener("abort", abort);
            resolve(payload.embeddings as number[][]);
          });
        });
        req.on("socket", socket => socket.once("connect", () => {
          if (socket.remoteAddress !== hostname) stop("connection_failed");
        }));
        req.on("error", () => stop("connection_failed"));
        timer = setTimeout(() => stop("timeout"), timeout);
        input.signal.addEventListener("abort", abort, { once: true });
        if (input.signal.aborted) abort();
        else req.end(body);
      });
    } catch (error) {
      if (error instanceof EmbeddingProviderError) throw error;
      return fail("connection_failed");
    } finally { busy = false; }
  } });
}
