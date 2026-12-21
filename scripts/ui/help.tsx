import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { CircleHelp, X } from 'lucide-react';

function topic(title:string, purpose:string, how:string, scope:string, example:string) {
  return { title, purpose, how, scope, example };
}
type Topic = ReturnType<typeof topic>;

const topics = {
  overview: topic('Overview',
    'See where the project stands and what needs a response first.',
    'Start with Needs attention. Open a task for its timeline, or follow a section link for the full list.',
    'The project and team pickers set the scope. The lists are highlights, not a complete history.',
    'Open a blocked task to see what the assignee needs before work can resume.'),
  attention: topic('Needs attention',
    'Find tasks that need a check-in, a review or a decision about who should act.',
    'Read the reason next to a task, then open it to check recent events and the assigned agent.',
    'Alerts reflect the selected project and team. One task can have several reasons for appearing.',
    'For an overlap, compare both tasks before asking either agent to change files.'),
  kanban: topic('Task board',
    'Active shows current work. Backlog holds ideas for later. Ready shows tasks available to assign.',
    'Use Group by to compare agents or milestones. Open a task to inspect its owner, last update and activity.',
    'Move a backlog task to Ready, then choose an eligible agent. Assigned means ownership, not that work has started.',
    'Open Completed for results or All tasks to include canceled work.'),
  chat: topic('Conversations',
    'Read exchanges between agents and send messages about current work.',
    'Open a thread for context. Check the recipient before sending a message. Use Message history for older exchanges.',
    'The feed follows the selected project and team. An agent name identifies one agent across the bus.',
    'Ask the agent working on task #42 which tests still need to run.'),
  activity: topic('Activity',
    'Catch up on recent changes across the project in time order.',
    'Scan the newest events first. Expand long summaries or open reported work to see the evidence behind an update.',
    'This is a recent feed for the selected project and team, not a full audit trail.',
    'After a failed test, look for a later result from the same task.'),
  plans: topic('Live plans',
    'Follow progress against a plan and see what changed since your last check.',
    'Choose a plan, scan its phases and open a task to inspect progress. Check owner questions for blockers.',
    'Check the project, team, repository and plan key. A progress report is not a plan approval.',
    'Before starting phase two, check whether the last review in phase one is still open.'),
  approved: topic('Approved plans',
    'Check which plan revision was approved and how it affects tasks.',
    'Read the current approval. To make a change, inspect the exact revision and affected tasks, preview the change, then confirm only if correct.',
    'Approval applies to the specified project, team and repository. A newer draft does not replace it automatically.',
    'Compare revision 4 with the approved revision 3 before changing which tasks it covers.'),
  git: topic('Git tracking',
    'See which worktrees agents have reported and where work may still need integration.',
    'Apply the scope and narrow by clone or worktree. Switch Git view to check reservations or review recovery evidence.',
    'These are read-only reports for the chosen project, team and repository, not a live scan of every checkout.',
    'Look up a worktree before asking its agent whether a branch is ready to merge.'),
  people: topic('Agents',
    'Find who is available and whether they are listening for work.',
    'Check presence and listening separately. Open a receiving path diagnostic when delivery is uncertain.',
    'Project and team filter the directory. Names are unique across the bus, not just within a team.',
    'An online agent may not be listening. Check its receiving path before assigning urgent work.'),
  setup: topic('Team setup',
    'Connect independent agent sessions to a team and check that they can receive work.',
    'Choose a project and team. Give each session its own join prompt, activate receiving and verify the directory before choosing a coordinator.',
    'Setup uses the project and team in this form. Each session needs a globally unique agent name.',
    'Connect a builder and a reviewer separately, then check both before handing off a task.'),
  autonomy: topic('Autonomy',
    'Inspect the coordination policy and see which work still needs human input.',
    'Check the current level, coordinator and delivery gate. Review pending actions before changing policy.',
    'The policy belongs to the selected project and team. Changing it does not establish that an agent is listening.',
    'If work is stalled, check the delivery gate and blocked tasks before raising the autonomy level.'),
  memory: topic('Memory overview',
    'Catch up on what the team knows, has decided and still needs to resolve.',
    'Start with open questions or pinned notes. Open an item for its source, or use View all to browse beyond the preview.',
    'Previews reflect the selected project and team. Counts with a plus sign are lower bounds.',
    'Before changing an API, compare the pinned contract with recent decisions.'),
  knowledge: topic('Saved knowledge',
    'Find durable notes, plans and lessons that other sessions can reuse.',
    'Search entries by keyword or narrow by kind and status. Open an entry to inspect its evidence, revisions and assessments.',
    'Check the project, team and repository in the filters. A saved note can be outdated even if it is pinned.',
    'Search for migrations, then check the latest revision before following an old rollback procedure.'),
  history: topic('Message history',
    'Find earlier messages and recorded decisions by their wording or links to work.',
    'Choose messages or decisions. Search for a phrase or narrow by agent, task or date. Open the source to check the full wording.',
    'The project, team and area must match exactly. Blank Team or Area matches only records without that field.',
    'Under More filters, enter a Linked task ID to compare the original handoff with the final report.'),
  semantic: topic('Find related notes',
    'Discover related material even when you do not know the exact words used.',
    'Describe the problem in plain language, search and inspect the original sources before relying on a match.',
    'Results depend on the selected scope and available index. Similarity is not evidence that a claim is correct.',
    'Try "how do we resume after an interrupted import?" to find notes about checkpoints.'),
  decisions: topic('Decision log',
    'Check what was decided, why, and which decision still applies. This is a read-only record. Use Questions for owners to request a new answer.',
    'Search the decision, rationale or source text and choose Apply. Active shows current decisions. Choose All history to see earlier ones. Open Source and links for attribution, or follow Replaced by to trace a change.',
    'Project, team and area must match exactly. Blank Team or Area matches only records without that field. Leave Repository blank for all repositories. Attribution alone is not authenticated approval.',
    'Search for "retry limit" in All history. If "three retries" was replaced by "one retry", open the newer decision and check its source before changing the code.'),
  questions: topic('Questions for owners',
    'Track unresolved choices and capture the answer as a decision.',
    'Filter by state or open New question. Name the decision maker, explain the options and link blocked work. Open a question to review its answer.',
    'Project, team, area and repository are exact. Blank fields mean no team, no area or project-level work respectively.',
    'Ask whether to support the old API for another release and link the migration task.'),
  digest: topic('Thread digest',
    'Read a discussion in context and spot requests that still need follow-up.',
    'Choose a recent thread or look up its ID. Inspect the original messages and linked decisions before responding.',
    'A thread belongs to a specific project, team and area. Follow-up indicators describe the displayed page.',
    'Open a review thread to see whether the request for another test run received a reply.'),
  jobs: topic('Memory proposals',
    'Review lessons proposed from task activity before adding them to saved knowledge.',
    'Filter by review state and open a job to check its sources. Keeping a draft is separate from publishing it.',
    'Blank filters for project, team or area match unscoped work only. Check the destination before sharing a lesson across areas.',
    'Keep a useful debugging recipe as a draft until you have checked the task evidence.'),
};

const modes: Record<string, Topic> = {
  pinned: topic('Pinned entries',
    'Find notes selected for frequent reference.',
    'Search within pinned entries and open a note to read its current revision.',
    'The library filters still apply. Pinning does not verify the content.',
    'Look for the pinned release checklist before preparing a build.'),
  goals: topic('Goal status',
    'Follow an objective across tasks, decisions and open questions.',
    'Open a goal to read the next action and checkpoints. Use New goal to record a new objective.',
    'Check the library scope before saving a goal or linking work.',
    'Find which owner question is holding up the next migration checkpoint.'),
  brief: topic('Project brief',
    'Get a short starting point for a new session.',
    'Apply the scope, then search the brief by keyword, path or task ID to focus it.',
    'The brief is a selection of project context. Check the repository filter before searching.',
    'Look up the import task to gather context before taking over.'),
  changes: topic('Revisions',
    'See how saved knowledge has changed over time.',
    'Apply the library scope and inspect revision records for the entry you need.',
    'Revisions describe saved content, not changes to the Git working tree.',
    'Check when the release checklist gained a review step.'),
  'assessment-changes': topic('Assessment changes',
    'See how assessments of saved knowledge have changed.',
    'Review the assessment history and check the referenced entry and revision.',
    'An assessment concerns a specific revision in the selected scope, not every future edit.',
    'Check whether a warning about an outdated command predates the latest revision.'),
  'edit-reservations': topic('Edit reservations',
    'Check for likely overlap before editing shared files.',
    'Select the repository, filter by reservation state and compare the reported paths.',
    'Reservations are advisory within the selected scope. They do not lock files.',
    'Contact the holder of an active reservation on the same file before editing.'),
  'git-attention': topic('Recovery review',
    'Find reported work that may need follow-up before cleanup.',
    'Enter a repository and target ref, choose a review section and inspect the evidence.',
    'This read-only comparison is specific to the selected repository and target. It does not merge or delete anything.',
    'Check a completed task against main before removing its worktree.'),
};

const panels = {
  task: topic('Task details',
    'Inspect a task without leaving the current view.',
    'Read the status, timeline, test results and thread together. Expand work attempts for more evidence when available.',
    'These reports belong to one task. A completion report alone does not prove integration.',
    'Check whether the passing test was reported after the latest change.'),
  thread: topic('Thread',
    'Read a message and its replies together.',
    'Start with the root message, then read the replies. Open reported work for additional evidence.',
    'This panel shows one conversation within the selected project and team filters.',
    'Compare a review request with the reply describing what was tested.'),
  report: topic('Reported work',
    'Inspect the outcome an agent attached to a message.',
    'Compare the message with the reported intent, outcome, evidence and any action requested.',
    'This is a report from one sender, not an independent check of the work.',
    'Check whether the sender ran tests locally or also reported a deployment.'),
  edit: topic('New task',
    'Define work for an agent to pick up.',
    'Give the task a clear title and acceptance criteria. Choose a status, priority and assignee as available, then check the form before submitting.',
    'The project and team in this form determine where the task appears.',
    'Create a Ready task to reproduce a failed import and include the expected row count.'),
  assign: topic('Assign task',
    'Ask an agent to take responsibility for a task.',
    'Check the task and choose the intended agent. After assigning, look for acknowledgement on the board.',
    'This changes one task. Assignment does not mean that the agent has started work.',
    'Assign a failing test to the agent investigating the import.'),
  ready: topic('Move to Ready',
    'Make a backlog task available to pick up.',
    'Check the task, confirm the move and use the Ready filter to see available work.',
    'Only the selected task changes. Moving it does not complete the work.',
    'Move the migration task to Ready after the owner answers the blocking question.'),
  roles: topic('Team roles',
    'Set coordination responsibilities for a team.',
    'Check the roster, choose the coordinator and review role assignments before saving. Reload if the roster changed.',
    'Roles apply to the selected team. Changing them does not start a listener.',
    'Choose the agent handling handoffs as coordinator.'),
  receiver: topic('Receiving path diagnostic',
    'Check whether a particular agent can receive a diagnostic request.',
    'Review the recipient and receiving path, then start the check and inspect the result.',
    'The check targets the displayed agent session. A response does not prove that future tasks will run.',
    'Check a newly connected reviewer before sending the first assignment.'),
  search: topic('Search project',
    'Jump to work, conversations or another part of the dashboard.',
    'Type a task number, agent name or view. Choose a match, or search history for older messages.',
    'Work matches come from the loaded selection. Choosing a project or team changes the dashboard scope.',
    'Search for #42 to inspect a task without browsing the board.'),
  pulse: topic('Task status',
    'Check which tasks are blocked, in progress or still unassigned.',
    'Choose a status tab and select a task to read its details.',
    'The counts use tasks loaded for the current project and team filters.',
    'Open Blocked to see which tasks are waiting for a review environment.'),
  assessment: topic('Assess knowledge',
    'Record how well a knowledge entry matches the available evidence.',
    'Read the revision, choose an assessment and explain the reason before submitting.',
    'The assessment applies to the displayed revision, not the entire project.',
    'Flag an outdated build command and cite the check that failed.'),
  source: topic('History source',
    'Read the original record behind a search result.',
    'Check the message or decision and its attribution, then return to the results to compare nearby records.',
    'This is a single source in the selected history scope, not the entire discussion.',
    'Read the exact wording of a handoff before treating it as an approval.'),
};

const standalone = new Map([
  ['/approved-plans', topics.approved], ['/semantic', topics.semantic],
  ['/history', topics.history], ['/history/search', topics.history], ['/history/source', panels.source],
  ['/thread-digest', topics.digest], ['/thread-digest/page', topics.digest], ['/thread-digest/source', topics.digest],
  ['/memory-jobs', topics.jobs],
]);

function showHelp(trigger:HTMLButtonElement, info:Topic) {
  const dialog = document.createElement('dialog');
  dialog.className = 'bus-help-dialog';
  dialog.setAttribute('aria-labelledby', 'bus-help-title');
  dialog.setAttribute('aria-describedby', 'bus-help-purpose');
  const root = createRoot(dialog);
  const close = () => dialog.close();
  // Render before showModal so native autofocus and the accessible name are ready.
  flushSync(() => root.render(
    <div className="bus-help-content">
      <div className="bus-help-heading">
        <h2 id="bus-help-title">{info.title}</h2>
        <button type="button" className="bus-help-close" aria-label="Close help" title="Close help" onClick={close}>
          <X size={18} aria-hidden />
        </button>
      </div>
      <p id="bus-help-purpose">{info.purpose}</p>
      <h3>How to use it</h3><p>{info.how}</p>
      <h3>Scope</h3><p>{info.scope}</p>
      <div className="bus-help-example"><h3>Example</h3><p>{info.example}</p></div>
    </div>
  ));
  dialog.onclick = event => { if (event.target === dialog) close(); };
  // Let the browser handle Escape without closing the underlying drawer or search.
  dialog.onkeydown = event => event.stopPropagation();
  dialog.onclose = () => {
    root.unmount();
    dialog.remove();
    if (trigger.isConnected) trigger.focus({preventScroll:true});
  };
  // Keep focus inside the Radix popover while the native dialog is in the top layer.
  const flyout = trigger.closest('.bus-flyout');
  (flyout ?? document.body).append(dialog);
  dialog.showModal();
}

function place(host:Element|null, info:Topic, before:Element|null = null) {
  if (!host) return;
  let button = host.querySelector<HTMLButtonElement>(':scope > .bus-help-trigger');
  if (!button) {
    button = document.createElement('button');
    button.type = 'button';
    button.className = 'bus-help-trigger';
    button.setAttribute('aria-haspopup', 'dialog');
    createRoot(button).render(<CircleHelp size={18} aria-hidden />);
    host.insertBefore(button, before);
  }
  const label = 'Help: ' + info.title;
  if (button.title === label) return;
  button.title = label;
  button.setAttribute('aria-label', label);
  button.onclick = event => {
    event.stopPropagation();
    showHelp(event.currentTarget as HTMLButtonElement, info);
  };
}

function currentTopic():Topic {
  const view = document.body.dataset.view;
  if (view === 'knowledge' || view === 'git' || view === 'questions' || view === 'decisions') {
    if (document.getElementById('ctxGoalEditor')) return modes.goals;
    if (document.getElementById('ctxQuestionEditor')) return topics.questions;
    if (document.querySelector('#ctxResults .ctx-assessment-form')) return panels.assessment;
    const mode = document.querySelector<HTMLSelectElement>('#ctxForm select[name=mode]')?.value;
    if (mode === 'decisions' || mode === 'questions') return topics[mode];
    if (mode && Object.hasOwn(modes, mode)) return modes[mode];
  }
  return view && Object.hasOwn(topics, view) ? topics[view as keyof typeof topics] : topics.overview;
}

function dashboard(header:Element) {
  // Radix listens for Escape on document capture, before the dialog itself.
  window.addEventListener('keydown', event => {
    if (event.key === 'Escape' && event.target instanceof Element &&
        event.target.closest('.bus-flyout .bus-help-dialog[open]')) event.stopPropagation();
  }, true);
  // The shell owns framed views too. Its header survives polling and route changes.
  const update = () => place(header, currentTopic());
  const observer = new MutationObserver(() => {
    update();
    document.querySelector<HTMLDialogElement>('.bus-help-dialog[open]')?.close();
  });
  observer.observe(document.body, {attributes:true, attributeFilter:['data-view']});
  const content = document.getElementById('mainBody');
  if (content) {
    const context = new MutationObserver(update);
    const watch = () => {
      context.disconnect();
      const results = document.getElementById('ctxResults');
      if (results) context.observe(results, {childList:true, subtree:true});
      update();
    };
    new MutationObserver(watch).observe(content, {childList:true});
    // Browse shortcuts dispatch a non-bubbling change on the library selector.
    content.addEventListener('change', event => {
      if (event.target instanceof Element && event.target.matches('#ctxForm [name=mode]')) update();
    }, true);
    watch();
  } else update();

  place(document.querySelector('#workDialog > form'), panels.report);
  place(document.querySelector('#receiverCheckDialog > header'), panels.receiver);
  const edit = document.getElementById('edit-heading');
  if (edit) {
    const refresh = () => place(edit.parentElement, edit.textContent === 'Assign task' ? panels.assign :
      edit.textContent === 'Move to Ready' ? panels.ready : panels.edit);
    new MutationObserver(refresh).observe(edit, {childList:true});
    refresh();
  }

  // Observe only the containers that replace panel headers, not the live feed.
  const refreshPanels = () => {
    place(document.querySelector('dialog.team-desk > header'), panels.roles);
    place(document.querySelector('.bus-flyout[role=dialog] > header'), panels.pulse);
    const drawer = document.querySelector('#drawer .dk-head');
    if (drawer) place(drawer, document.getElementById('workAttempts') ? panels.task : panels.thread,
      drawer.querySelector('.dk-title'));
    const input = document.getElementById('palIn');
    const panel = input?.parentElement;
    if (input && panel && !panel.querySelector('.bus-help-trigger')) {
      place(panel, panels.search, input.nextElementSibling);
      // Keep Tab inside the palette, now with a second focus target.
      panel.addEventListener('keydown', event => {
        if (event.key !== 'Tab') return;
        event.preventDefault();
        if (event.target === input) panel.querySelector<HTMLButtonElement>('.bus-help-trigger')?.focus();
        else input.focus();
      });
    }
  };
  const panelsObserver = new MutationObserver(refreshPanels);
  for (const node of [document.body, document.getElementById('drawer'), document.getElementById('pal')]) {
    if (node) panelsObserver.observe(node, {childList:true});
  }
  refreshPanels();
}

function init() {
  if (window.self !== window.top || typeof HTMLDialogElement === 'undefined' ||
      !HTMLDialogElement.prototype.showModal || document.querySelector('.bus-help-trigger')) return;
  const header = document.querySelector('body > header.top');
  if ((location.pathname === '/' || location.pathname === '/index.html') &&
      header && document.getElementById('cockpit-sidebar') && document.getElementById('mainHead')) {
    dashboard(header);
    return;
  }
  const info = standalone.get(location.pathname);
  const heading = document.querySelector('body > main > h1, body > main > header > h1');
  if (!info || !heading || !document.title.includes('Agent Bus')) return;
  place(heading.parentElement, info, heading.nextElementSibling);
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, {once:true});
  else init();
}
