import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getKnowledgeSchema, searchKnowledgeSchema, writeKnowledgeSchema } from "../src/core/project-context.js";
import { runKnowledgeRetrievalEval } from "./knowledge-retrieval-corpus.js";

const previous = process.env.AGENT_BUS_DIR;
const dir = mkdtempSync(join(tmpdir(), "agent-bus-knowledge-eval-"));
process.env.AGENT_BUS_DIR = dir;
const { closeDb } = await import("../src/db.js");
try {
  const { register, writeKnowledge, searchKnowledge, getKnowledge } = await import("../src/bus.js");
  const writers = new Map<string, string>();
  await runKnowledgeRetrievalEval({
    async put(entry) {
      const input = writeKnowledgeSchema.parse({ ...entry, by_agent: "eval-writer" });
      const scope = JSON.stringify([input.project, input.team ?? null]);
      let writer = writers.get(scope);
      if (writer === undefined) {
        writer = `eval-writer-${writers.size + 1}`;
        register({ name: writer, project: input.project, team: input.team ?? null });
        writers.set(scope, writer);
      }
      writeKnowledge({ ...input, by_agent: writer });
    },
    async search(query) {
      const result = searchKnowledge(searchKnowledgeSchema.parse(query));
      return { ...result, items: result.items.map(item => ({ ...item })) };
    },
    async get(query) {
      return getKnowledge(getKnowledgeSchema.parse(query));
    },
  });
} finally {
  closeDb();
  if (previous === undefined) delete process.env.AGENT_BUS_DIR;
  else process.env.AGENT_BUS_DIR = previous;
  rmSync(dir, { recursive: true, force: true });
}
