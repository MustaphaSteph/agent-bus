// Group spelling and whitespace variants, not different error codes, platforms or URLs.
export function signalKey(title:string):string {
  return title.normalize("NFKC").toLowerCase().trim().replace(/\s+/gu, " ");
}

type Failure = {recipe:string; passed:boolean; revision:string; task_id:number; created_at:number};
export function recurringFailures(receipts:Failure[]) {
  const failures = new Map<string,Set<string>>();
  for(const row of receipts) {
    if(row.passed) continue;
    const group = failures.get(row.recipe) ?? new Set<string>();
    group.add(row.task_id + ":" + row.revision);
    failures.set(row.recipe,group);
  }
  return [...failures].filter(([,keys]) => keys.size >= 2).map(([recipe,keys]) => ({
    key:recipe, title:"Run " + recipe + " before handoff and review any failures.", count:keys.size
  }));
}
