// Keep queue membership independent from grouping and presentation.
const taskQueues = [["active","Active"],["backlog","Backlog"],["ready","Ready"],["completed","Completed"],["all","All tasks"]];
export const taskToolbar = `
  <div class="queue-bar">
    <div class="queue-tabs" role="group" aria-label="Task queue">
      ${taskQueues.map(([key,label]) => `<button type="button" data-task-queue="${key}" aria-pressed="${key === "active"}">${label}<span aria-hidden="true">0</span></button>`).join("")}
    </div>
    <label class="queue-group">Group by
      <select id="task-group" aria-label="Group tasks by">
        <option value="status">Status</option>
        <option value="milestone">Milestone</option>
        <option value="agent">Agent</option>
      </select>
    </label>
  </div>`;

export const taskBoardScript = String.raw`
  function tasksInQueue(tasks,queue) {
    switch (queue) {
      case "all": return tasks;
      case "backlog": return tasks.filter(t => t.state === "backlog");
      case "ready": return tasks.filter(t => t.ready === true && t.state === "open");
      case "completed": return tasks.filter(t => t.state === "completed");
      default: return tasks.filter(t => !["completed","backlog","canceled"].includes(t.state));
    }
  }
  function updateQueues(tasks,queue) {
    for (const button of document.querySelectorAll("[data-task-queue]")) {
      const key = button.dataset.taskQueue;
      button.setAttribute("aria-pressed",String(queue === key));
      const count = String(tasksInQueue(tasks,key).length);
      const badge = button.querySelector("span");
      if (badge && badge.textContent !== count) badge.textContent = count;
    }
  }
  function taskSections(tasks,group) {
    if (!group || group === "status" || !tasks.length) return [["",tasks]];
    const groups = new Map();
    for (const task of tasks) {
      const key = group === "agent" ? task.claimed_by || task.pending_assignee || "Unassigned" : task.milestone || "No milestone";
      if (!groups.has(key)) groups.set(key,[]);
      groups.get(key).push(task);
    }
    return [...groups].sort(([a],[b]) => a.localeCompare(b,undefined,{numeric:true}));
  }
  function defaultLane(label,queue) {
    if (queue === "ready") return label === "Todo";
    if (queue === "backlog") return label === "Backlog";
    if (queue === "completed") return label === "Done";
    return ["Todo","Assigned","Doing","Review"].includes(label) || (queue === "all" && label === "Backlog");
  }
`;
