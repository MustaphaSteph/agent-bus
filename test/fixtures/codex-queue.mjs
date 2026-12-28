#!/usr/bin/env node
import { appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";
const args = process.argv.slice(2);
if (args.join(" ") === "queue --help") console.log("--message --thread");
else {
  appendFileSync(join(process.env.AGENT_BUS_DIR, "calls"), JSON.stringify(args) + "\n");
  if (existsSync(join(process.env.AGENT_BUS_DIR, "reject"))) process.exitCode = 1;
}
