import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync, constants, fstatSync, mkdtempSync, openSync, readSync, realpathSync,
  rmSync, statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { z } from "zod";

const name = z.string().min(1).max(64).regex(/^[A-Za-z0-9_.-]+$/);
const recipeName = z.string().min(1).max(100).regex(/^[A-Za-z0-9_.-]+$/);
const literal = z.string().max(8192).refine(value => !value.includes("\0"));
const absolutePath = literal.refine(isAbsolute);
const request = z.object({
  project: name, team: name.optional(), task_id: z.number().int().positive().safe(),
  cwd: absolutePath, recipe: recipeName, config: absolutePath,
}).strict();
const definition = z.object({
  name: recipeName,
  argv: z.array(literal).min(1).max(128)
    .refine(([file]) => file === "node" || (!!file && isAbsolute(file))),
  timeout_ms: z.number().int().min(1).max(1_800_000).default(120_000),
}).strict();
const config = z.object({ recipes: z.array(definition).min(1).max(128) }).strict();
type Recipe = z.infer<typeof definition>;

function contains(directory: string, file: string): boolean {
  const path = relative(directory, file);
  return !isAbsolute(path) && path !== ".." && !path.startsWith(".." + sep);
}

function readRecipe(file: string, selected: string, excluded: string[], uid: number): Recipe {
  const invalid = new Error("Expected a trusted operator-owned recipe file outside the repository");
  let data: string;
  try {
    const parent = realpathSync.native(dirname(file));
    const path = join(parent, basename(file));
    if (excluded.some(root => contains(root, path) || contains(root, file))) throw invalid;
    for (let dir = parent; ; dir = dirname(dir)) {
      const stat = statSync(dir);
      if (stat.uid !== uid && stat.uid !== 0) throw invalid;
      if ((stat.mode & 0o022) && !(stat.mode & 0o1000)) throw invalid;
      if (dir === dirname(dir)) break;
    }
    // Check the opened object, not just the path. NONBLOCK also avoids hanging on a FIFO.
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      const limit = 64 * 1024;
      if (!stat.isFile() || stat.uid !== uid || stat.nlink !== 1 ||
          (stat.mode & 0o022) || stat.size > limit) throw invalid;
      const buffer = Buffer.alloc(limit + 1);
      const bytes = readSync(fd, buffer, 0, buffer.length, 0);
      if (bytes !== stat.size) throw invalid;
      data = new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, bytes));
    } finally {
      closeSync(fd);
    }
  } catch {
    throw invalid;
  }

  let recipes: Recipe[];
  try {
    recipes = config.parse(JSON.parse(data)).recipes;
  } catch {
    throw new Error("Invalid verification recipe configuration");
  }
  if (new Set(recipes.map(item => item.name)).size !== recipes.length) {
    throw new Error("Duplicate verification recipe name");
  }
  const recipe = recipes.find(item => item.name === selected);
  if (!recipe) throw new Error("Unknown verification recipe");
  return recipe;
}

function git(cwd: string, ...args: string[]): string {
  try {
    // Sparse checkout can clear skip-worktree in memory for files present on disk.
    const output = execFileSync("git", [
      "--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false",
      "-c", "core.sparseCheckout=false", ...args,
    ], {
      cwd, encoding: "utf8", timeout: 15_000, killSignal: "SIGKILL",
      maxBuffer: args[0] === "ls-files" ? 16 * 1024 * 1024 : 64 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        PATH: "/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_TERMINAL_PROMPT: "0", GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "",
        GIT_NO_REPLACE_OBJECTS: "1",
      },
    });
    return args[0] === "rev-parse" ? output.replace(/\n$/, "") : output;
  } catch {
    throw new Error("Cannot verify Git checkout");
  }
}

function repository(cwd: string): string[] {
  const paths = git(cwd, "rev-parse", "--show-toplevel", "--absolute-git-dir",
    "--path-format=absolute", "--git-common-dir").split("\n");
  if (paths.length !== 3 || !paths.every(isAbsolute)) throw new Error("Invalid Git working tree");
  return paths;
}

function requireVisibleIndex(root: string): void {
  const maxSubmodules = 32;
  const roots = [root];
  for (const directory of roots) {
    // -v and -f lowercase tags for assume-unchanged and fsmonitor-valid.
    // Accept only ordinary H entries at stage zero, never S (skip-worktree).
    const records = git(directory, "ls-files", "--cached", "--stage", "-v", "-f", "-z");
    let start = 0;
    while (start < records.length) {
      const end = records.indexOf("\0", start);
      if (end < 0) throw new Error("Incomplete Git index listing");
      const entry = records.slice(start, end);
      const header = /^H (100644|100755|120000|160000) ([a-f0-9]{40}(?:[a-f0-9]{24})?) 0\t/.exec(entry);
      if (!header || entry.length === header[0].length) {
        throw new Error("Verification requires a fully visible Git index without assume-unchanged or skip-worktree");
      }
      start = end + 1;
      if (header[1] !== "160000") continue;

      // Superproject status alone cannot detect hidden entries in a nested index.
      const path = entry.slice(header[0].length);
      const sub = join(directory, path);
      try {
        if (roots.length > maxSubmodules || path.includes("\uFFFD") || !contains(directory, sub) ||
            realpathSync.native(sub) !== sub || git(sub, "rev-parse", "--show-toplevel") !== sub ||
            git(sub, "rev-parse", "--verify", "HEAD^{commit}") !== header[2]) throw new Error();
      } catch {
        throw new Error("Cannot verify Git submodule checkout");
      }
      roots.push(sub);
    }
  }
}

function cleanHead(root: string): string {
  const head = () => git(root, "rev-parse", "--verify", "HEAD^{commit}");
  const revision = head();
  requireVisibleIndex(root);
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(revision) ||
      git(root, "status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignore-submodules=none") ||
      head() !== revision) {
    throw new Error("Verification requires a clean, stable Git HEAD");
  }
  return revision;
}

interface Outcome {
  passed: boolean;
  summary: string;
}

function failed(summary: string): Outcome {
  return { passed: false, summary };
}

async function execute({ argv, timeout_ms }: Recipe, cwd: string): Promise<Outcome> {
  const home = mkdtempSync(join(tmpdir(), "agent-bus-verify-"));
  try {
    const file = argv[0] === "node" ? process.execPath : argv[0]!;
    return await new Promise<Outcome>((resolve) => {
      const child = spawn(file, argv.slice(1), {
        cwd, shell: false, detached: true, stdio: "ignore",
        env: {
          PATH: dirname(process.execPath) + ":/usr/bin:/bin",
          HOME: home, TMPDIR: home, AGENT_BUS_DIR: join(home, "bus"), CI: "1",
        },
      });
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        // POSIX detached children lead their own group, including ordinary test workers.
        if (child.pid) {
          try { process.kill(-child.pid, "SIGKILL"); }
          catch { child.kill("SIGKILL"); }
        }
      }, timeout_ms);
      child.once("error", () => {
        clearTimeout(timer);
        resolve(failed("Could not start verification"));
      });
      child.once("exit", code => {
        clearTimeout(timer);
        if (timedOut) resolve(failed("Verification timed out"));
        else if (code === null) resolve(failed("Verification terminated by signal"));
        else if (code !== 0) resolve(failed(`Verification exited with code ${code}`));
        else resolve({ passed: true, summary: "Verification passed" });
      });
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

/** Operator CLI only. No bus writes, authorization decisions or remote execution. */
export async function runVerification(input: z.input<typeof request>) {
  const parsed = request.safeParse(input);
  if (!parsed.success) throw new Error("Invalid verification input");
  if (!process.geteuid) throw new Error("Verification requires POSIX file and process controls");
  const { project, team, task_id, recipe, config, cwd: requested } = parsed.data;
  let cwd: string;
  try { cwd = realpathSync.native(requested); }
  catch { throw new Error("Invalid verification working directory"); }
  const paths = repository(cwd);
  const selected = readRecipe(config, recipe, paths, process.geteuid());
  const identity = {
    version: 1, name: recipe, cwd: relative(paths[0]!, cwd) || ".",
    argv: selected.argv, timeout_ms: selected.timeout_ms,
  };
  const digest = createHash("sha256").update(JSON.stringify(identity)).digest("hex");
  const revision = cleanHead(paths[0]!);
  const start = performance.now();
  let outcome = await execute(selected, cwd).catch(() => failed("Could not run or clean up verification"));
  const duration_ms = Math.round(performance.now() - start);
  try {
    if (realpathSync.native(requested) !== cwd ||
        repository(cwd).some((path, i) => paths[i] !== path) || cleanHead(paths[0]!) !== revision) {
      outcome = failed("Verification checkout or HEAD changed");
    }
  } catch {
    outcome = failed("Verification checkout is dirty or could not be verified");
  }
  return {
    project, ...(team === undefined ? {} : { team }), task_id, revision, recipe, digest,
    duration_ms, ...outcome,
  };
}
