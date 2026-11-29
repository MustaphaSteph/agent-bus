// Compare exact detail records only. Both reads must already be authorized in the same workspace.
type Revision = {
  project: string; team: string | null; repo_id: string | null; key: string; version: number;
  kind: string; status: string; title: string; summary: string; content: string;
  paths: string[]; evidence: unknown[]; task_id: number | null; pinned: boolean;
  by_agent: string; source?: string; publication?: unknown;
};

export function compareKnowledgeRevisions(before: Revision, after: Revision):
  Array<{field: string; label: string; before: string; after: string}> {
  if (!before || !after || typeof before.project !== "string" ||
      typeof before.key !== "string" || !before.key.trim() || before.key.length>128 || before.key.includes("\0") ||
      ![before.project,before.team,before.repo_id].every(v=>v===null ||
        (typeof v==="string" && v.trim() && v.length<=128 && v!=="*" && !v.includes("\0"))) ||
      before.project!==after.project || before.team!==after.team || before.repo_id!==after.repo_id ||
      before.key!==after.key || !Number.isSafeInteger(before.version) || before.version<1 ||
      !Number.isSafeInteger(after.version) || after.version!==before.version+1 ||
      ![before,after].every(r=>[r.kind,r.status,r.title,r.summary,r.content,r.by_agent].every(s=>typeof s==="string") &&
        typeof r.pinned==="boolean" && (r.task_id===null || (Number.isSafeInteger(r.task_id) && r.task_id!>0)) &&
        Array.isArray(r.paths) && r.paths.every(path=>typeof path==="string") && Array.isArray(r.evidence))) {
    throw new Error("Cannot compare these knowledge revisions.");
  }
  const changes: Array<{field:string; label:string; before:string; after:string}>=[];
  const labels = { title:"Title", summary:"Summary", content:"Content", kind:"Kind", status:"Status",
    pinned:"Pinned", task_id:"Linked task", paths:"Paths", evidence:"Evidence", by_agent:"Recorded by",
    source:"Source", publication:"Publication receipt" } as const;
  for (const key of Object.keys(labels) as Array<keyof typeof labels>) {
    const values: string[]=[];
    for (const revision of [before,after]) {
      const value=revision[key];
      if (value===null || value===undefined) values.push("None");
      else if (key==="pinned") values.push(value?"Yes":"No");
      else if (key==="paths" && Array.isArray(value)) values.push(JSON.stringify(value,null,2));
      else if (key==="evidence" || key==="publication") {
        // Object key order is not meaningful. Preserve list order and all evidence fields.
        values.push(JSON.stringify(value,(_key,entry:unknown)=>{
          if(!entry || typeof entry!=="object" || Array.isArray(entry)) return entry;
          const data=entry as Record<string,unknown>;
          return Object.fromEntries(Object.keys(data).sort().map(name=>[name,data[name]]));
        },2));
      } else values.push(String(value));
    }
    if(values[0]===values[1]) continue;
    let label:string=labels[key];
    if(key==="content" && Math.max(values[0]!.length,values[1]!.length)>1200) {
      // Keep the entire changed span. Only elide identical outer text, without splitting code points.
      const left=Array.from(values[0]!),right=Array.from(values[1]!);
      const limit=Math.min(left.length,right.length);
      let head=0,tail=0;
      while(head<limit && left[head]===right[head]) head++;
      while(tail<limit-head && left[left.length-1-tail]===right[right.length-1-tail]) tail++;
      const start=head>=300?head-80:0, end=tail>=300?tail-80:0;
      if(start || end) {
        const omitted=[];
        if(start) omitted.push(start+" before");
        if(end) omitted.push(end+" after");
        label+=" (identical characters omitted: "+omitted.join(", ")+")";
        values[0]=left.slice(start,left.length-end).join("");
        values[1]=right.slice(start,right.length-end).join("");
      }
    }
    changes.push({field:key,label,before:values[0]!,after:values[1]!});
  }
  return changes;
}
