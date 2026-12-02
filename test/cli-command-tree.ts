// Command-tree parity: every command and option published in an earlier release must still exist.
// Usage: tsx test/cli-command-tree.ts [--write <cli.js> <fixture.json>]
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

type Tree = Record<string, { options: string[]; commands: Tree }>;

export function commandTree(cli: string, path: string[] = []): Tree {
  const home = mkdtempSync(join(tmpdir(), "agent-bus-tree-"));
  try {
    // Write help to a file: on macOS a long help text written to a pipe can be cut off at exit.
    const out = join(home, "help.txt"), fd = openSync(out, "w");
    try {
      execFileSync(process.execPath, [cli, ...path, "--help"], {
        stdio: ["ignore", fd, "ignore"], env: { ...process.env, HOME: home, AGENT_BUS_DIR: join(home, "bus"), NO_COLOR: "1" },
      });
    } finally { closeSync(fd); }
    const help = readFileSync(out, "utf8");
    // Commander prints the parent's help for an unknown name; never recurse on that.
    assert(path.length < 6 && help.includes(`Usage: agent-bus ${path.join(" ")}`.trimEnd()), `no help for: ${path.join(" ")}`);
    const section = (title: string) => {
      const start = help.indexOf(`\n${title}:\n`);
      if (start < 0) return [];
      const lines = help.slice(start + title.length + 3).split("\n");
      const end = lines.findIndex(line => line && !line.startsWith(" "));
      return (end < 0 ? lines : lines.slice(0, end)).filter(line => /^ {2}\S/.test(line)).map(line => line.trim().split(/\s{2,}/)[0]!);
    };
    const options = section("Options").flatMap(spec => spec.split(/,\s*/)).map(flag => flag.split(/[ =]/)[0]!).filter(flag => flag.startsWith("--")).sort();
    const tree: Tree = {};
    for (const spec of section("Commands")) {
      const name = spec.split(" ")[0]!.split("|")[0]!;
      if (name === "help") continue;
      const child = commandTree(cli, [...path, name]);
      tree[name] = { options: child[""]!.options, commands: child[""]!.commands };
    }
    return { "": { options, commands: tree } };
  } finally { rmSync(home, { recursive: true, force: true }); }
}

function missing(expected: Tree, actual: Tree, prefix: string[] = []): string[] {
  return Object.entries(expected).flatMap(([name, node]) => {
    const here = actual[name], path = [...prefix, name].filter(Boolean).join(" ") || "(root)";
    if (!here) return [`command: ${path}`];
    return [...node.options.filter(option => !here.options.includes(option)).map(option => `option: ${path} ${option}`),
      ...missing(node.commands, here.commands, [...prefix, name])];
  });
}

if (process.argv[2] === "--write") {
  writeFileSync(process.argv[4]!, JSON.stringify(commandTree(resolve(process.argv[3]!)), null, 1) + "\n");
} else {
  const fixture = resolve("test/fixtures/cli-0.43.0-commands.json");
  const lost = missing(JSON.parse(readFileSync(fixture, "utf8")) as Tree, commandTree(resolve("dist/cli/index.js")));
  assert.deepEqual(lost, [], `commands or options removed since 0.43.0:\n${lost.join("\n")}`);
  console.log("PASS CLI keeps every 0.43.0 command and option");
}
