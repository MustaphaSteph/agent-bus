import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Explicit public GETs only. No gh, Git checkout, curl config, credentials or bus.
if (process.argv.includes("--live")) {
  const dir = mkdtempSync(join(tmpdir(), "agent-bus-public-pr-"));
  const previous = process.env.AGENT_BUS_DIR;
  process.env.AGENT_BUS_DIR = dir;
  try {
    const { collectGitHub } = await import("../src/git/github.js");
    function read(path: string): unknown {
      assert(path.startsWith("repos/cli/cli/"));
      return JSON.parse(execFileSync("curl", ["-q", "-fsS", "--max-time", "15", "https://api.github.com/" + path], {
        env: { PATH: process.env.PATH }, encoding: "utf8", maxBuffer: 8 * 1024 * 1024,
      }));
    }
    const collect = () => collectGitHub("cli/cli", "trunk", read).pull_requests.filter(pr =>
      pr.checks && pr.checks.state !== "none" && pr.checks.state !== "unknown");
    const first = collect();
    const second = collect();
    const pr = first.find(a => second.some(b => a.number === b.number && a.head_sha === b.head_sha));
    assert(pr, "No open PR with visible check runs on the same head twice; check rate limits or retry later");
    const repeat = second.find(b => b.number === pr.number && b.head_sha === pr.head_sha)!;
    console.log(pr.url, pr.head_sha);
    for (const { checks, reviews } of [pr, repeat]) console.log(JSON.stringify({ checks, reviews }));
  } finally {
    if (previous === undefined) delete process.env.AGENT_BUS_DIR; else process.env.AGENT_BUS_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  }
}
