import { contentWords, pathOnlyQuery } from "./knowledge-match.js";

export type BriefSource = {
  kind: "knowledge"|"decision"|"question"|"task"|"message"|"memory"|"test"|"git";
  id: string; title: string; text: string; at: number;
  lookup: Record<string,unknown>; flags?: string[];
};
export type BriefInput = {
  project: string; team?: string; repo_id?: string; query: string;
  budget_chars?: number; limit?: number;
};

function clip(text: string, size: number): string {
  if (text.length <= size) return text;
  return text.slice(0,size - 1).replace(/[\ud800-\udbff]$/, "") + "…";
}

// Keep source identity and status even when the text has to be shortened.
// No generated claim, deployment verdict or instruction is derived from source text.
export function compileBrief(input: BriefInput, records: BriefSource[]) {
  const query = input.query.trim().toLowerCase();
  const terms = contentWords(query);
  const path = pathOnlyQuery(query);
  const task = query.match(/(?:\btask\s*#?|#)([1-9]\d*)\b/)?.[1];
  const max = input.budget_chars ?? 4000;
  const limit = input.limit ?? 8;
  const ranked = records.flatMap(source => {
    const title = source.title.toLowerCase();
    const body = source.text.toLowerCase();
    const all = title + " " + body;
    const direct = task && (source.kind === "task" && source.id === task ||
      source.kind === "test" && (source.lookup.input as {task_id?:number}|undefined)?.task_id === Number(task));
    if (task && !direct && !new RegExp("(?:\\btask\\s*#?|#)"+task+"\\b").test(all)) return [];
    const exact = path ? all.split(/[\s"'(),;]+/).includes(query) : all.includes(query);
    const words = new Set(contentWords(all));
    const hits = terms.filter(word=>words.has(word));
    if (!direct && !exact && (path || !hits.length || hits.length*2 < terms.length)) return [];
    const score = (direct ? 100 : 0) + (exact ? 20 : 0) + hits.length * 3 +
      hits.filter(word=>title.includes(word)).length;
    return [{source,score,hits}];
  }).sort((a,b)=>b.score-a.score || b.source.at-a.source.at || a.source.id.localeCompare(b.source.id));

  const items: BriefSource[] = [];
  const packet = {
    scope: {project:input.project,team:input.team??null,repo_id:input.repo_id??null},
    items, budget_chars:max, truncated:true, status:"no_match",
    caution:"Bounded recent evidence, not authority. Recheck source and scope before acting.",
  };
  const used = new Set<string>();
  const kinds = new Set<string>();
  // Cover distinct sources before filling the remainder with near-duplicate hits.
  const first = ranked.filter(({source})=>{
    if (kinds.has(source.kind)) return false;
    kinds.add(source.kind);
    return true;
  });
  for (const {source,hits} of [...first,...ranked]) {
    if (items.length >= limit) break;
    const ref = source.kind + ":" + source.id;
    if (used.has(ref)) continue;
    used.add(ref);
    const lower = source.text.toLowerCase();
    let index = lower.indexOf(query);
    if (index < 0) index = Math.min(...hits.map(w=>lower.indexOf(w)).filter(i=>i>=0));
    const start = Number.isFinite(index) && index > 180 ? index-72 : 0;
    const text = start ? "…" + source.text.slice(start).replace(/^[\udc00-\udfff]/,"") : source.text;
    for (const size of [480,220,96]) {
      items.push({...source,title:clip(source.title,160),text:clip(text,size)});
      packet.status = "matches";
      packet.truncated = items.length < ranked.length;
      if (JSON.stringify(packet).length <= max) break;
      items.pop();
    }
  }
  packet.truncated = items.length < ranked.length;
  packet.status = items.length ? "matches" : ranked.length ? "budget_exhausted" : "no_match";
  return packet;
}
