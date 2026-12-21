import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const run = (...args) => execFileSync('git', args, { maxBuffer: 64 * 1024 * 1024 });
const allowedRoots = new Set(['.github', '.githooks', 'docs', 'scripts', 'skills', 'src', 'test']);
const allowedFiles = new Set(['.gitignore', 'LICENSE', 'README.md', 'AGENTS.md', 'CLAUDE.md', 'GEMINI.md', 'llms.txt', 'package.json', 'package-lock.json', 'tsconfig.json']);
const forbiddenPath = /(?:(?:^|\/)apps\/|wrangler|\.dev\.vars|(?:^|\/)\.env(?:\.|$)|\.pem$|\.key$)/i;
// Only these Cloud *client* files may ship. Any other path naming cloud is treated as hosted service code.
const cloudClientPath = /^(?:(?:src|dist)\/cli\/(?:cloud|cloud-listen|cloud-context|wake\/cloud|wake\/receiver-presence)\.(?:ts|js|d\.ts|js\.map|d\.ts\.map)|docs\/cloud\.md|skills\/agent-bus-cloud\/SKILL\.md|test\/(?:cloud-context|cloud-listen|cloud-semantic-cli|cloud-client)\.ts|test\/fixtures\/cloud-wake-channel\.mjs)$/;
// Hosted service internals, private repository and deployment markers. Client names such as
// cloud_workspace, AGENT_BUS_CLOUD_TOKEN and the agent-bus-cloud MCP server name are allowed.
const forbiddenText = /DurableObject|WORKSPACE_BUS|AUTH_PUBLIC_ORIGIN|OAUTH_KV|AGENT_BUS_CLOUD_DB|AGENT_BUS_CLOUD_AUTH_SECRET|AGENT_BUS_CLOUD_ENV|wrangler\.toml|workers\.dev|apps\/cloud|check:cloud|MustaphaSteph\/agent-bus-cloud/;
const textFile = /\.(?:tsx?|js|mjs|json|yaml|yml|toml|md|txt|html|css|sh|map)$/;
const violations = new Set();

function inspect(path, read, packed = false) {
  const root = path.split('/')[0];
  if (forbiddenPath.test(path) || (/cloud/i.test(path) && !cloudClientPath.test(path)) || !(allowedFiles.has(path) || allowedRoots.has(root) || (packed && root === 'dist'))) {
    violations.add(`Disallowed path: ${path}`);
  }
  if (path.startsWith('skills/') && !path.startsWith('skills/agent-bus/') && path !== 'skills/agent-bus-cloud/SKILL.md') violations.add(`Unexpected skill: ${path}`);
  // The gate must name forbidden markers to detect them, but ships no app code.
  if (path === 'scripts/check-publication.mjs') return;
  if (textFile.test(path) && forbiddenText.test(read().toString('utf8'))) violations.add(`Private implementation marker: ${path}`);
}

for (const path of run('ls-files', '-z').toString().split('\0').filter(Boolean)) inspect(path, () => readFileSync(path));
// Guard the next publication without rewriting existing repository history.
const entries = run('ls-files', '--stage', '-z').toString().split('\0').filter(Boolean);
for (const line of entries) {
    const tab = line.indexOf('\t');
    const [mode, hash, stage] = line.slice(0, tab).split(' ');
    const path = line.slice(tab + 1);
    if (!['100644', '100755'].includes(mode) || stage !== '0') { violations.add(`Unsupported Git entry: ${path}`); continue; }
    inspect(path, () => run('cat-file', 'blob', hash));
}
const [archive] = JSON.parse(execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }));
for (const file of archive.files) inspect(file.path, () => readFileSync(file.path), true);
const paths = new Set(archive.files.map(file => file.path));
for (const path of ['dist/cli/index.js', 'dist/mcp/server.js', 'dist/ui-assets.generated.js', 'skills/agent-bus/SKILL.md']) assert(paths.has(path), `Missing package entry: ${path}`);
assert(forbiddenPath.test('apps/cloud/src/worker.ts'));
assert(forbiddenText.test('WORKSPACE_BUS') && !forbiddenText.test('AGENT_BUS_CLOUD_TOKEN cloud_workspace agent-bus-cloud'));
assert(!forbiddenPath.test('src/cli/delivery.ts') && cloudClientPath.test('dist/cli/cloud.js') && !cloudClientPath.test('src/cli/cloud-server.ts'));
if (violations.size) throw new Error([...violations].join('\n'));
console.log(`Publication check passed: ${entries.length} current index entries and ${archive.files.length} package entries contain no hosted service code. Historical commits are not audited.`);
