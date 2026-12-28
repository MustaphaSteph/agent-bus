import * as React from "react";
import {
  flexRender, getCoreRowModel, getFilteredRowModel, getSortedRowModel, useReactTable,
  type ColumnDef, type SortingState,
} from "@tanstack/react-table";
import {
  ArrowDown, ArrowUp, ArrowUpDown, Ban, Circle, CircleCheck, CircleDashed,
  CircleDot, CirclePause, CircleX, ListFilter, Milestone, Search, Timer, UserRound,
} from "lucide-react";
import { Button } from "./primitives";

export interface Task {
  id: number;
  title: string;
  state: string;
  claimed_by?: string | null;
  pending_assignee?: string | null;
  milestone?: string | null;
  ready?: boolean;
  can_manage?: boolean;
  priority?: number;
  updated_at?: number;
}

const stateIcons = new Map([
  ["backlog", CircleDashed], ["open", Circle], ["claimed", CircleDot],
  ["working", Timer], ["blocked", CirclePause], ["completed", CircleCheck],
  ["failed", CircleX], ["canceled", Ban],
]);
const updatedFormat = new Intl.DateTimeFormat(undefined, {
  month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
});

function stateLabel(state: string) {
  return state.charAt(0).toUpperCase() + state.slice(1).replaceAll("_", " ");
}

function owner(task: Task) {
  return task.claimed_by || task.pending_assignee || "";
}

function priorityLabel(value: number) {
  return value === 2 ? "Urgent" : value === 1 ? "High" : value === 0 ? "Normal" : "P" + value;
}

function State({ state }: { state: string }) {
  const Icon = stateIcons.get(state) ?? Circle;
  return (
    <span className="wl-state tw:inline-flex tw:items-center tw:gap-1.5" data-state={state}>
      <Icon size={14} aria-hidden="true" />{stateLabel(state)}
    </span>
  );
}

function Updated({ value }: { value?: number }) {
  if (value == null) return <span aria-label="No update time">&ndash;</span>;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return <span>&ndash;</span>;
  return <time dateTime={date.toISOString()} title={date.toLocaleString()}>{updatedFormat.format(date)}</time>;
}

export function Worklist({ tasks, onOpen, onAction }: { tasks: Task[]; onAction?: (id: number) => void; onOpen: (id: number) => void }) {
  const v2 = typeof document !== "undefined" && document.documentElement.dataset.busV2 === "true";
  const [query, setQuery] = React.useState("");
  const [state, setState] = React.useState("");
  const [assignee, setAssignee] = React.useState("");
  const [sorting, setSorting] = React.useState<SortingState>([{ id: "updated_at", desc: true }]);
  const search = React.useRef<HTMLInputElement>(null);

  // Keep selected options available even when a live board update removes the last match.
  const states = React.useMemo(() => [...new Set([...tasks.map(t => t.state), state].filter(Boolean))].sort(), [tasks, state]);
  const owners = React.useMemo(() => [...new Set([...tasks.map(owner), assignee.slice(1)].filter(Boolean))].sort(), [tasks, assignee]);
  const columns = React.useMemo<ColumnDef<Task>[]>(() => [
    { accessorKey: "id", header: "ID", cell: ({ row }) => <bdi dir="ltr">#{row.original.id}</bdi> },
    {
      accessorKey: "title", header: "Task", sortingFn: "alphanumeric",
      cell: ({ row: { original: task } }) => (
        <button type="button" className="wl-open" onClick={() => onOpen(task.id)}>
          <span className="tw:sr-only">Open task #{task.id}: </span>{task.title}
        </button>
      ),
    },
    {
      accessorKey: "state", header: "State", filterFn: "equals",
      cell: ({ row }) => <State state={row.original.state} />,
    },
    {
      id: "owner", header: "Owner", accessorFn: owner, filterFn: "equals",
      cell: ({ row: { original: task } }) => onAction && task.can_manage !== false && !owner(task) && (task.ready || task.state === "backlog") ? (
        <button className="wl-action" type="button" data-state={task.state} onClick={() => onAction(task.id)}>
          {task.state === "backlog" ? "Move to Ready" : "Assign"}
        </button>
      ) : (
        <span className="wl-owner tw:inline-flex tw:items-center tw:gap-1.5" data-owner={task.claimed_by ? "assigned" : task.pending_assignee ? "pending" : "none"}>
          <UserRound size={14} aria-hidden="true" />
          <span>
            {!task.claimed_by && task.pending_assignee && <span className="wl-pending">Pending: </span>}
            {owner(task) || "Unassigned"}
          </span>
        </span>
      ),
    },
    {
      id: "milestone", header: "Milestone", accessorFn: t => t.milestone || undefined,
      sortUndefined: "last", sortingFn: "alphanumeric",
      cell: ({ row }) => row.original.milestone
        ? <span className="wl-mile tw:inline-flex tw:items-center tw:gap-1.5">
            <Milestone size={14} aria-hidden="true" />{row.original.milestone}
          </span>
        : <span className="wl-none">&ndash;</span>,
    },
    {
      accessorKey: "priority", header: "Priority", sortingFn: "basic", sortDescFirst: true, sortUndefined: "last",
      cell: ({ row }) => row.original.priority == null ? <span>&ndash;</span> : v2
        ? <span data-wl-priority={row.original.priority}>{priorityLabel(row.original.priority)}</span>
        : "P" + row.original.priority,
    },
    {
      accessorKey: "updated_at", header: "Updated", sortingFn: "basic", sortDescFirst: true, sortUndefined: "last",
      cell: ({ row }) => <Updated value={row.original.updated_at} />,
    },
  ], [onOpen, onAction, v2]);

  const columnFilters = React.useMemo(() => [
    ...(state ? [{ id: "state", value: state }] : []),
    // A prefix distinguishes the empty owner (unassigned) from no filter.
    ...(assignee ? [{ id: "owner", value: assignee.slice(1) }] : []),
  ], [state, assignee]);
  const table = useReactTable({
    data: tasks, columns, getRowId: task => String(task.id),
    state: { sorting, globalFilter: query.trim().toLowerCase(), columnFilters },
    getColumnCanGlobalFilter: column => column.id === "title",
    globalFilterFn: ({ original: task }, _id, term: string) => [
      "#" + task.id, task.title, task.state, stateLabel(task.state), owner(task) || "Unassigned",
      task.milestone, task.priority == null ? "" : "P" + task.priority,
      v2 && task.priority != null ? priorityLabel(task.priority) : "",
    ].join(" ").toLowerCase().includes(term),
    autoResetPageIndex: false, // This table has no pagination to reset on each keystroke.
    onSortingChange: setSorting, enableMultiSort: false, enableSortingRemoval: false,
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getSortedRowModel: getSortedRowModel(),
  });
  const rows = table.getRowModel().rows;
  const headers = table.getFlatHeaders();
  const sort = sorting[0]!;
  const Direction = sort.desc ? ArrowDown : ArrowUp;
  const filtered = Boolean(query || state || assignee);

  function clearFilters() {
    setQuery("");
    setState("");
    setAssignee("");
    search.current?.focus();
  }

  return (
    <section className="ab-worklist" aria-label="Task worklist">
      <div className="wl-tools tw:flex tw:items-center tw:gap-2 tw:flex-wrap">
        <label className="wl-search tw:flex tw:items-center tw:gap-2">
          <Search size={16} aria-hidden="true" />
          <input ref={search} type="search" aria-label="Search tasks" placeholder="Search tasks"
            value={query} onChange={event => setQuery(event.target.value)} />
        </label>
        <select aria-label="Filter by state" value={state} onChange={event => setState(event.target.value)}>
          <option value="">All states</option>
          {states.map(value => <option key={value} value={value}>{stateLabel(value)}</option>)}
        </select>
        <select aria-label="Filter by owner" value={assignee} onChange={event => setAssignee(event.target.value)}>
          <option value="">All owners</option>
          <option value="=">Unassigned</option>
          {owners.map(name => <option key={name} value={"=" + name}>{name}</option>)}
        </select>
        {filtered && <Button type="button" className="wl-clear" variant="ghost" size="sm" onClick={clearFilters}>Clear filters</Button>}
        <div className="wl-sort tw:items-center tw:gap-2">
          <select aria-label="Sort by" value={sort.id}
            onChange={event => table.getColumn(event.target.value)?.toggleSorting()}>
            {headers.map(({ column }) => (
              <option key={column.id} value={column.id}>{String(column.columnDef.header)}</option>
            ))}
          </select>
          <Button type="button" variant="outline" size="icon"
            aria-label={sort.desc ? "Sort ascending" : "Sort descending"}
            title={sort.desc ? "Sort ascending" : "Sort descending"}
            onClick={() => table.getColumn(sort.id)?.toggleSorting()}>
            <Direction size={16} aria-hidden="true" />
          </Button>
        </div>
        <span className="wl-summary" role="status" aria-atomic="true">
          <bdi dir="ltr"><strong>{rows.length}</strong> of {tasks.length} {tasks.length === 1 ? "task" : "tasks"}</bdi>
        </span>
      </div>
      <table aria-label="Tasks" role="table">
        <thead role="rowgroup">
          <tr role="row">
            {headers.map(({ column }) => {
              const order = column.getIsSorted();
              const Icon = order === "asc" ? ArrowUp : order === "desc" ? ArrowDown : ArrowUpDown;
              return (
                <th key={column.id} role="columnheader" scope="col" data-col={column.id}
                  aria-sort={order ? (order === "asc" ? "ascending" : "descending") : undefined}>
                  <span className="wl-label">{String(column.columnDef.header)}</span>
                  <button type="button" onClick={column.getToggleSortingHandler()}>
                    {String(column.columnDef.header)}<Icon size={13} aria-hidden="true" />
                  </button>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody role="rowgroup">
          {rows.map(row => (
            <tr role="row" key={row.id}>
              {row.getVisibleCells().map(cell => (
                <td role="cell" key={cell.id} data-col={cell.column.id}>
                  {flexRender(cell.column.columnDef.cell, cell.getContext())}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {!rows.length && (
        <div className="wl-empty tw:flex tw:flex-col tw:items-center tw:gap-2">
          {v2 && !filtered ? <CircleDashed size={22} aria-hidden="true" /> : <ListFilter size={22} aria-hidden="true" />}
          {filtered ? "No matching tasks" : v2 ? "No tasks in this view" : "No tasks yet"}
          {v2 && filtered && <button type="button" className="wl-action" onClick={clearFilters}>Show all tasks in this view</button>}
        </div>
      )}
    </section>
  );
}
