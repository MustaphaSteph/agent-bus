import { icons } from "../core/live-view.js";

// Same Lucide 0.468.0 subset and license as the live plan surface.
const glyphs = { ...icons, ...{
  "plus": '<path d="M5 12h14M12 5v14"/>',
  "table": '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M3 9h18M3 15h18M9 9v12M15 9v12"/>',
  "layout-dashboard": "<rect width=\"7\" height=\"9\" x=\"3\" y=\"3\" rx=\"1\" /><rect width=\"7\" height=\"5\" x=\"14\" y=\"3\" rx=\"1\" /><rect width=\"7\" height=\"9\" x=\"14\" y=\"12\" rx=\"1\" /><rect width=\"7\" height=\"5\" x=\"3\" y=\"16\" rx=\"1\" />",
  "inbox": "<polyline points=\"22 12 16 12 14 15 10 15 8 12 2 12\" /><path d=\"M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z\" />",
  "columns-3": "<rect width=\"18\" height=\"18\" x=\"3\" y=\"3\" rx=\"2\" /><path d=\"M9 3v18\" /><path d=\"M15 3v18\" />",
  "activity": "<path d=\"M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2\" />",
  "users": "<path d=\"M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2\" /><circle cx=\"9\" cy=\"7\" r=\"4\" /><path d=\"M22 21v-2a4 4 0 0 0-3-3.87\" /><path d=\"M16 3.13a4 4 0 0 1 0 7.75\" />",
  "folder-kanban": "<path d=\"M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z\" /><path d=\"M8 10v4\" /><path d=\"M12 10v2\" /><path d=\"M16 10v6\" />",
  "message-square-text": "<path d=\"M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z\" /><path d=\"M13 8H7\" /><path d=\"M17 12H7\" />",
  "brain": "<path d=\"M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z\" /><path d=\"M12 5a3 3 0 1 1 5.997.125 4 4 0 0 1 2.526 5.77 4 4 0 0 1-.556 6.588A4 4 0 1 1 12 18Z\" /><path d=\"M15 13a4.5 4.5 0 0 1-3-4 4.5 4.5 0 0 1-3 4\" /><path d=\"M17.599 6.5a3 3 0 0 0 .399-1.375\" /><path d=\"M6.003 5.125A3 3 0 0 0 6.401 6.5\" /><path d=\"M3.477 10.896a4 4 0 0 1 .585-.396\" /><path d=\"M19.938 10.5a4 4 0 0 1 .585.396\" /><path d=\"M6 18a4 4 0 0 1-1.967-.516\" /><path d=\"M19.967 17.484A4 4 0 0 1 18 18\" />",
  "layers": "<path d=\"M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z\" /><path d=\"M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12\" /><path d=\"M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17\" />",
  "x": "<path d=\"M18 6 6 18\" /><path d=\"m6 6 12 12\" />",
  "hash": "<line x1=\"4\" x2=\"20\" y1=\"9\" y2=\"9\" /><line x1=\"4\" x2=\"20\" y1=\"15\" y2=\"15\" /><line x1=\"10\" x2=\"8\" y1=\"3\" y2=\"21\" /><line x1=\"16\" x2=\"14\" y1=\"3\" y2=\"21\" />",
  "arrow-right": "<path d=\"M5 12h14\" /><path d=\"m12 5 7 7-7 7\" />",
  "radio": "<path d=\"M4.9 19.1C1 15.2 1 8.8 4.9 4.9\" /><path d=\"M7.8 16.2c-2.3-2.3-2.3-6.1 0-8.5\" /><circle cx=\"12\" cy=\"12\" r=\"2\" /><path d=\"M16.2 7.8c2.3 2.3 2.3 6.1 0 8.5\" /><path d=\"M19.1 4.9C23 8.8 23 15.1 19.1 19\" />",
  "panel-left": "<rect width=\"18\" height=\"18\" x=\"3\" y=\"3\" rx=\"2\" /><path d=\"M9 3v18\" />",
  "monitor": "<rect width=\"20\" height=\"14\" x=\"2\" y=\"3\" rx=\"2\" /><line x1=\"8\" x2=\"16\" y1=\"21\" y2=\"21\" /><line x1=\"12\" x2=\"12\" y1=\"17\" y2=\"21\" />"
} };
type Icon = keyof typeof glyphs;
function icon(name: Icon, size = 17) {
  return `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${glyphs[name]}</svg>`;
}

function nav(view: string, label: string, glyph: Icon, path?: string, id?: string) {
  const tag = path ? "a" : "button";
  const attr = path ? `href="${path}"` : 'type="button"';
  return `<${tag} ${attr} ${id ? 'id="'+id+'"' : ""} class="viewitem" data-view="${view}">${icon(glyph)}<span>${label}</span><span class="c" id="vc-${view}"></span></${tag}>`;
}

export function workspaceHeader() {
  return `<header class="top">
    <button type="button" id="plan-menu" aria-expanded="false" aria-controls="cockpit-sidebar" aria-label="Toggle navigation" title="Toggle navigation">${icon("menu",21)}</button>
    <div class="brand">
      <svg viewBox="0 0 48 30" width="37" height="27" aria-hidden="true">
        <defs><linearGradient id="bus" x2="1" y2=".6"><stop stop-color="#00d9f8"/><stop offset=".64" stop-color="#0a95fa"/><stop offset="1" stop-color="#7058fa"/></linearGradient></defs>
        <path d="M5 20H27L16 3 6 19M4 27H39a6 6 0 0 0 0-12h-8 6a6 6 0 0 0 0-12H24M27 20l5 7" fill="none" stroke="url(#bus)" stroke-linecap="round" stroke-linejoin="round" stroke-width="3.4"/>
        <g fill="var(--panel)" stroke="#09bcff" stroke-width="1.8"><circle cx="4" cy="20" r="2.1"/><circle cx="4" cy="27" r="2.1"/></g>
      </svg>
      <h1>Agent Bus</h1><span>Local</span>
    </div>
    <div class="scope-bar">
      <label class="picker project">${icon("folder-kanban")}<select aria-label="Project" id="project-picker"></select>${icon("chevrons-up-down",14)}</label>
      <span class="slash">/</span>
      <label class="picker team">${icon("hash",15)}<select aria-label="Team" id="team-picker"></select>${icon("chevron-down",15)}</label>
      <span id="scopeText" hidden></span>
    </div>
    <button id="cmdkBtn" aria-label="Search project" title="Search project">${icon("search")}<span>Search project</span><kbd>⌘ K</kbd></button>
    <div id="bus-pulse"></div>
  </header>
  <div class="shell">
    <nav class="sidebar" id="cockpit-sidebar" aria-label="Project navigation">
      <div class="navlist">
        ${nav("overview","Overview","layout-dashboard")}
        ${nav("attention","Needs attention","inbox")}
        ${nav("kanban","Task board","columns-3")}
        ${nav("chat","Conversations","messages-square")}
        ${nav("activity","Activity","activity")}
        <div class="s-grp">Delivery</div>
        ${nav("plans","Live plans","list-checks","/plans","live-plans")}
        ${nav("approved","Approved plans","shield-check","/approved-plans")}
        ${nav("git","Git tracking","git-branch")}
        <div class="s-grp">Team</div>
        ${nav("people","Agents","users")}
        ${nav("setup","Team setup","link")}
        ${nav("autonomy","Autonomy","radio")}
        <div class="s-grp">Project memory</div>
        ${nav("memory","Memory overview","layers")}
        ${nav("knowledge","Saved knowledge","book-open")}
        ${nav("history","Message history","history","/history")}
        ${nav("semantic","Find related notes","brain","/semantic")}
        ${nav("decisions","Decision log","circle-check")}
        ${nav("questions","Questions for owners","circle-alert")}
        ${nav("digest","Thread digest","message-square-text","/thread-digest")}
        ${process.env.AGENT_BUS_MEMORY_MAINTENANCE === "1" ? nav("jobs","Memory proposals","layers","/memory-jobs","memory-jobs-link") : ""}
      </div>
      <div class="sync"><i></i><span id="clock" role="status">Connecting</span><button id="refresh" title="Refresh project" aria-label="Refresh project">${icon("refresh-cw",15)}</button></div>
    </nav>
    <main id="plan-panel" aria-label="Live plans" hidden></main>
    <main id="embedded" hidden></main>`;
}

export const workspaceIcons = Object.fromEntries(Object.keys(glyphs).map(name => [name,icon(name as Icon)]));
