import type { MemoryProposal } from "./memory-proposal.js";

export const publicationKey = /^adopted:[a-z0-9][a-z0-9-]{0,55}$/;

// Input is a validated proposal. The identity is for exact duplicates, not semantic matches.
export function buildMemoryLesson(p:MemoryProposal,job:{id:number;task_id:number}) {
  const subject = "Reported "+p.kind+": "+p.summary;
  const title = subject.length<=180 ? subject : subject.slice(0,177).replace(/[\uD800-\uDBFF]$/u,"")+"...";
  const lines=[subject];
  if(p.successful_approach)lines.push("Reported successful approach: "+p.successful_approach);
  if(p.failed_approach)lines.push("Reported failed approach: "+p.failed_approach);
  if(p.file_path)lines.push("Reported file: "+p.file_path);
  if(p.commit)lines.push("Reported commit: "+p.commit);
  const evidence:Array<{source:"task"|"other"|"commit";ref:string}>=[
    {source:"task",ref:String(job.task_id)},{source:"other",ref:"memory-job:"+job.id},
    ...p.evidence_event_ids.map(id=>({source:"other" as const,ref:"task-event:"+id})),
  ];
  if(p.commit)evidence.push({source:"commit",ref:p.commit});
  return {title,summary:subject,content:lines.join("\n\n"),paths:p.file_path?[p.file_path]:[],evidence,
    identity:JSON.stringify(["reported-lesson-v1",p.kind,p.summary,p.successful_approach??null,p.failed_approach??null,p.file_path??null,p.commit??null])};
}
