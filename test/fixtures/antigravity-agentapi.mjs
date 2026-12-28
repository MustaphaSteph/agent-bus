#!/usr/bin/env node
import { writeFileSync } from "node:fs";
import { join } from "node:path";
const args = process.argv.slice(2);
if (args[0] === "get-conversation-metadata") {
  console.log(JSON.stringify({ conversationId: process.env.REJECT_METADATA ? "unrelated" : args[1] }));
} else if (args[0] === "send-message") {
  writeFileSync(join(process.env.AGENT_BUS_DIR, "agentapi-call"), JSON.stringify(args));
  console.log('{"ok":true}');
} else process.exitCode = 1;
