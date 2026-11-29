import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { EMBEDDING_PATH, EMBEDDING_PROTOCOL, EmbeddingProviderError, createLoopbackEmbeddingProvider } from "../src/core/embedding-provider.js";
import { SemanticRetrievalEngine, SemanticRetrievalError, semanticSourceHash, type EmbeddingDescriptor,
  type EmbeddingProvider, type SemanticScope, type SemanticSource } from "../src/core/semantic-retrieval.js";

const descriptor: EmbeddingDescriptor = { provider: "local-test-server", model: "geometry-not-a-model", revision: "fixture-1",
  dimensions: 3, representation: "fixture-raw-v1" };
const signal = () => new AbortController().signal;
const input = () => ({ purpose: "query" as const, texts: ["sound starvation"], signal: signal() });
const reply = (res: ServerResponse, changes: Record<string, unknown> = {}) => {
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify({ protocol: EMBEDDING_PROTOCOL, descriptor, embeddings: [[3, 4, 0]], ...changes }));
};
const errorIs = (code: EmbeddingProviderError["code"]) => (error: unknown) => {
  assert(error instanceof EmbeddingProviderError);
  assert.equal(error.code, code); assert.equal(error.message, `Local embedding provider: ${code}.`); return true;
};
async function serverTest(handler: (req: IncomingMessage, res: ServerResponse) => void,
  run: (endpoint: string) => Promise<void>, host = "127.0.0.1") {
  const server = createServer(handler);
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, host, resolve); });
  try {
    const address = server.address(); assert(address && typeof address !== "string");
    await run(`http://${host === "::1" ? "[::1]" : host}:${address.port}`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}
function engine(provider: EmbeddingProvider) {
  const scope: SemanticScope = { namespace: "fixture", project: "test", team: null, area: null, repo_id: null };
  const content = JSON.stringify({ text: "decoder underrun", detail: "DETAIL_ONLY_FIXTURE" });
  const source: SemanticSource = { scope, kind: "knowledge", source_id: "one", version: 1, status: "active",
    text: "decoder underrun", paths: [], source_hash: semanticSourceHash(content) };
  return new SemanticRetrievalEngine({ scope, enabled: true, provider, store: {
    snapshot: () => ({ scope, generation: 1, sources: [source] }), load: () => content,
  } });
}

const previous = process.env.AGENT_BUS_DIR, dir = mkdtempSync(join(tmpdir(), "agent-bus-embedding-provider-"));
process.env.AGENT_BUS_DIR = dir;
const passed: string[] = [];
const test = async (name: string, run: () => Promise<void> | void) => { await run(); passed.push(name); };
try {
  await test("configuration only; no connection until explicit embed; exact protocol and private descriptor", async () => {
    const requests: Array<{ method: string | undefined; path: string | undefined; body: unknown; auth: string | undefined }> = [];
    await serverTest((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (b: Buffer) => chunks.push(b));
      req.on("end", () => {
        requests.push({ method: req.method, path: req.url, body: JSON.parse(Buffer.concat(chunks).toString()), auth: req.headers.authorization });
        reply(res);
      });
    }, async endpoint => {
      const configured = { ...descriptor };
      const provider = createLoopbackEmbeddingProvider({ endpoint, descriptor: configured });
      configured.revision = "changed-after-construction";
      await new Promise<void>(resolve => setImmediate(resolve));
      assert.equal(requests.length, 0);
      assert(Object.isFrozen(provider) && Object.isFrozen(provider.descriptor));
      assert.deepEqual(await provider.embed(input()), [[3, 4, 0]]);
      assert.deepEqual(requests, [{ method: "POST", path: EMBEDDING_PATH, auth: undefined,
        body: { protocol: EMBEDDING_PROTOCOL, descriptor, purpose: "query", texts: ["sound starvation"] } }]);
      assert(!JSON.stringify(provider).includes(endpoint));
    });
  });

  await test("reject DNS, noncanonical IPs, credentials, query, fragments, paths and non-loopback endpoints", () => {
    for (const endpoint of ["", "http://localhost:1234", "https://127.0.0.1:1234", "http://127.1:1234",
      "http://2130706433:1234", "http://0x7f000001:1234", "http://0177.0.0.1:1234", "http://127.0.0.2:1234",
      "http://0.0.0.0:1234", "http://10.0.0.1:1234", "http://169.254.169.254:80", "http://example.com:80",
      "http://[::ffff:127.0.0.1]:1234", "http://[0:0:0:0:0:0:0:1]:1234", "http://127.0.0.1", "http://127.0.0.1:0",
      "http://127.0.0.1:65536", "http://127.0.0.1:0123", "http://u:p@127.0.0.1:1234", "http://127.0.0.1:1234?x=1",
      "http://127.0.0.1:1234#x", "http://127.0.0.1:1234/api/embed", "http://127.0.0.1:1234//", "http://127.0.0.1:1234\n"]) {
      assert.throws(() => createLoopbackEmbeddingProvider({ endpoint, descriptor }), errorIs("invalid_config"));
    }
    for (const options of [{ timeout_ms: NaN }, { timeout_ms: 30_001 }, { timeout_ms: 0 }, { timeout_ms: 1.5 },
      { max_request_bytes: Infinity }, { max_request_bytes: 1_048_577 }, { max_response_bytes: 8_388_609 },
      { max_response_bytes: 127 }, { descriptor: { ...descriptor, dimensions: 0 } },
      { descriptor: { ...descriptor, revision: "" } }, { descriptor: { ...descriptor, representation: "x\n" } }]) {
      assert.throws(() => createLoopbackEmbeddingProvider({ endpoint: "http://127.0.0.1:1", descriptor, ...options }), errorIs("invalid_config"));
    }
  });

  await test("literal IPv6 loopback", async () => {
    await serverTest((_req, res) => reply(res), async endpoint => {
      assert.deepEqual(await createLoopbackEmbeddingProvider({ endpoint, descriptor }).embed(input()), [[3, 4, 0]]);
    }, "::1");
  });

  await test("descriptor/provider/model/revision/dimensions/representation binding on every response", async () => {
    let change: Record<string, unknown> = {};
    await serverTest((_req, res) => reply(res, { descriptor: { ...descriptor, ...change } }), async endpoint => {
      const provider = createLoopbackEmbeddingProvider({ endpoint, descriptor });
      for (const candidate of [{ provider: "foreign" }, { model: "foreign" }, { revision: "fixture-2" },
        { dimensions: 4 }, { representation: "new-prefix" }, { unexpected: true }]) {
        change = {}; await provider.embed(input());
        change = candidate;
        await assert.rejects(provider.embed(input()), errorIs("descriptor_mismatch"));
      }
    });
  });

  await test("redirects and server error bodies are not followed or leaked", async () => {
    let requests = 0, status = 302;
    await serverTest((req, res) => {
      requests++; res.writeHead(status, { location: `http://${req.headers.host}/forbidden`, "content-type": "text/plain" });
      res.end("SYNTHETIC_SECRET");
    }, async endpoint => {
      const provider = createLoopbackEmbeddingProvider({ endpoint, descriptor });
      for (status of [301, 302, 303, 307, 308, 400, 500]) await assert.rejects(provider.embed(input()), errorIs("http_error"));
      assert.equal(requests, 7);
    });
  });

  await test("bounded request body and strict input shape before connection", async () => {
    let requests = 0;
    await serverTest((_req, res) => { requests++; reply(res); }, async endpoint => {
      const small = createLoopbackEmbeddingProvider({ endpoint, descriptor, max_request_bytes: 128 });
      await assert.rejects(small.embed(input()), errorIs("request_too_large"));
      const provider = createLoopbackEmbeddingProvider({ endpoint, descriptor });
      for (const bad of [{ texts: [] }, { texts: [""] }, { texts: ["x\0"] }, { texts: Array(1) },
        { texts: ["x".repeat(2049)] }, { texts: ["one", "two"] }, { purpose: "invalid" },
        { purpose: "document", texts: Array(33).fill("a") },
        { purpose: "document", texts: Array(9).fill("x".repeat(8192)) }]) {
        await assert.rejects(provider.embed({ ...input(), ...bad } as Parameters<EmbeddingProvider["embed"]>[0]), errorIs("invalid_request"));
      }
      assert.equal(requests, 0);
    });
  });

  await test("bounded declared and streamed response bytes", async () => {
    let declared = true;
    await serverTest((_req, res) => {
      res.setHeader("content-type", "application/json");
      if (declared) res.setHeader("content-length", "10000");
      res.write("x".repeat(300)); res.end("x".repeat(300));
    }, async endpoint => {
      const provider = createLoopbackEmbeddingProvider({ endpoint, descriptor, max_response_bytes: 512 });
      await assert.rejects(provider.embed(input()), errorIs("response_too_large"));
      declared = false;
      await assert.rejects(provider.embed(input()), errorIs("response_too_large"));
    });
  });

  await test("malformed JSON/protocol/content types/compression rejected without response leakage", async () => {
    let mode = "json";
    await serverTest((_req, res) => {
      if (mode === "json") { res.setHeader("content-type", "application/json"); res.end("SYNTHETIC_SECRET"); }
      else if (mode === "type") { res.setHeader("content-type", "text/html"); res.end("SYNTHETIC_SECRET"); }
      else if (mode === "gzip") { res.setHeader("content-encoding", "gzip"); reply(res); }
      else if (mode === "extra") reply(res, { extra: "SYNTHETIC_SECRET" });
      else reply(res, { protocol: "wrong-protocol" });
    }, async endpoint => {
      const provider = createLoopbackEmbeddingProvider({ endpoint, descriptor });
      for (mode of ["json", "type", "gzip", "extra", "protocol"]) await assert.rejects(provider.embed(input()), errorIs("invalid_response"));
    });
  });

  await test("wall timeout holds even while response bytes keep arriving", async () => {
    await serverTest((_req, res) => {
      res.setHeader("content-type", "application/json"); res.write("[");
      const timer = setInterval(() => res.write(" "), 5);
      res.on("close", () => clearInterval(timer));
    }, async endpoint => {
      await assert.rejects(createLoopbackEmbeddingProvider({ endpoint, descriptor, timeout_ms: 40 }).embed(input()), errorIs("timeout"));
    });
  });

  await test("preabort and active abort, one in-flight request, recovery without retry", async () => {
    let requests = 0, entered!: () => void, response: ServerResponse | undefined;
    const started = new Promise<void>(resolve => { entered = resolve; });
    await serverTest((_req, res) => { requests++; response = res; entered(); }, async endpoint => {
      const provider = createLoopbackEmbeddingProvider({ endpoint, descriptor });
      const pre = new AbortController(); pre.abort();
      await assert.rejects(provider.embed({ ...input(), signal: pre.signal }), errorIs("aborted"));
      assert.equal(requests, 0);
      const controller = new AbortController();
      const work = provider.embed({ ...input(), signal: controller.signal }); await started;
      await assert.rejects(provider.embed(input()), errorIs("busy"));
      controller.abort(); await assert.rejects(work, errorIs("aborted"));
      assert.equal(requests, 1);
      response?.destroy();
    });
  });

  await test("HTTP adapter and engine composition, full source expansion and core vector validation", async () => {
    let embeddings: unknown = [[3, 4, 0]];
    await serverTest((_req, res) => reply(res, { embeddings }), async endpoint => {
      const provider = createLoopbackEmbeddingProvider({ endpoint, descriptor });
      const core = engine(provider); await core.index();
      const result = await core.search({ query: "sound starvation" });
      assert.equal(result.semantic_status, "ready"); assert.equal(result.items.length, 1);
      assert(core.expand(result.items[0]!.citation).content.includes("DETAIL_ONLY_FIXTURE"));
      for (embeddings of [[], [[1, 0]], [[0, 0, 0]], [[null, 0, 0]], [[1e7, 0, 0]]]) {
        await assert.rejects(engine(provider).index(), (error: unknown) =>
          error instanceof SemanticRetrievalError && error.code === "invalid_embedding");
      }
      const fallback = await core.search({ query: "decoder underrun" });
      assert.equal(fallback.reason, "invalid_embedding"); assert.equal(fallback.items[0]!.literal_rank, 1);
    });
  });

  await test("proxy environment cannot redirect the explicit native loopback request", async () => {
    const keys = ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy", "NO_PROXY", "no_proxy"];
    const saved = keys.map(key => process.env[key]);
    try {
      for (const key of keys) process.env[key] = key.toLowerCase() === "no_proxy" ? "" : "http://127.0.0.1:1";
      await serverTest((_req, res) => reply(res), async endpoint => {
        assert.deepEqual(await createLoopbackEmbeddingProvider({ endpoint, descriptor }).embed(input()), [[3, 4, 0]]);
      });
    } finally {
      keys.forEach((key, i) => { if (saved[i] === undefined) delete process.env[key]; else process.env[key] = saved[i]; });
    }
  });

  await test("model evaluator skips unconfigured and configuration checks never contact an endpoint", async () => {
    const env: NodeJS.ProcessEnv = { ...process.env, AGENT_BUS_DIR: join(dir, "unused-child-bus") };
    for (const key of ["AGENT_BUS_SEMANTIC_EVAL_ENDPOINT", "AGENT_BUS_SEMANTIC_EVAL_DESCRIPTOR", "AGENT_BUS_SEMANTIC_EVAL_LOCAL_ONLY"])
      delete env[key];
    const run = (extra: NodeJS.ProcessEnv, args: string[] = []) => spawnSync(process.execPath,
      ["--import", "tsx", fileURLToPath(new URL("./semantic-retrieval-model-eval.ts", import.meta.url)), ...args],
      { env: { ...env, ...extra }, encoding: "utf8", timeout: 10_000, maxBuffer: 1_048_576 });
    const skipped = run({}); assert.equal(skipped.status, 0, skipped.stderr);
    assert.equal(JSON.parse(skipped.stdout).skipped, true); assert.equal(JSON.parse(skipped.stdout).network_calls, 0);
    let requests = 0;
    await serverTest((_req, res) => { requests++; reply(res); }, async endpoint => {
      const configured = { AGENT_BUS_SEMANTIC_EVAL_ENDPOINT: endpoint,
        AGENT_BUS_SEMANTIC_EVAL_DESCRIPTOR: JSON.stringify(descriptor), AGENT_BUS_SEMANTIC_EVAL_LOCAL_ONLY: "1" };
      const checked = run(configured, ["--check-config"]); assert.equal(checked.status, 0, checked.stderr);
      assert.equal(JSON.parse(checked.stdout).config_valid, true); assert.equal(JSON.parse(checked.stdout).network_calls, 0);
      for (const invalid of [{ AGENT_BUS_SEMANTIC_EVAL_LOCAL_ONLY: "0" },
        { AGENT_BUS_SEMANTIC_EVAL_ENDPOINT: "http://localhost:1234" }, { AGENT_BUS_SEMANTIC_EVAL_DESCRIPTOR: "SYNTHETIC_SECRET" }]) {
        const rejected = run({ ...configured, ...invalid }); assert.equal(rejected.status, 1);
        assert(!rejected.stderr.includes("SYNTHETIC_SECRET"));
      }
      assert.equal(requests, 0);
    });
  });

  console.log(JSON.stringify({ suite: "explicit loopback embedding adapter", passed: passed.length, groups: passed,
    protocol: EMBEDDING_PROTOCOL, model_calls: 0, fixtures: "temporary loopback HTTP servers with synthetic vectors; not semantic quality evidence" }));
} finally {
  if (previous === undefined) delete process.env.AGENT_BUS_DIR; else process.env.AGENT_BUS_DIR = previous;
  rmSync(dir, { recursive: true, force: true });
}
