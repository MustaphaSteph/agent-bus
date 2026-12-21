import type { Command } from "commander";
import { readFileSync, statSync } from "node:fs";
import { z } from "zod";
import { assertVerificationScope, autonomy, recordVerification } from "../bus.js";
import { autonomyInput, verificationReceipt } from "../core/autonomy-input.js";
import { collectSignals } from "./autonomy-intake.js";
import { runVerification } from "./autonomy-verify.js";
import { cloudAutonomy } from "./cloud.js";

type Destination = {cloudHost?:string; workspace?:string};
type Scope = {project:string; team?:string};
const batch=z.object({
  project:z.string(),team:z.string().optional(),coordinator:z.string().min(1),
  task_ids:z.array(z.number().int().positive().safe()).min(1).max(20)
}).strict();
const routing=z.object({
  level:z.number().int(),project:z.string(),team:z.string().nullable(),coordinator:z.string().nullable(),
  routes:z.array(z.object({task_id:z.number(),agent:z.string(),reason:z.string()}))
});
const snapshot = z.object({
  project:z.string(),team:z.string().nullable(),level:z.number().int().min(0).max(5),
  can_verify:z.boolean().optional(),tasks:z.array(z.object({id:z.number()})),
  receipts:z.array(z.object({
    task_id:z.number(),recipe:z.string(),revision:z.string(),passed:z.boolean(),
    digest:z.string().nullish().transform(s=>s??""),created_at:z.number()
  }))
});

function destination(opts:Destination) {
  if(opts.cloudHost===undefined && opts.workspace===undefined)return null;
  if(!opts.cloudHost || !opts.workspace)throw new Error("Provide both --cloud-host and --workspace.");
  return {host:opts.cloudHost,workspace:opts.workspace};
}

async function operate(input:Record<string,unknown>,opts:Destination) {
  const dest=destination(opts);
  const parsed=autonomyInput.parse(input);
  return dest ? cloudAutonomy(dest.host,dest.workspace,parsed) : autonomy(parsed,"operator");
}

export async function operatorOverview({project,team}:Scope,opts:Destination){
  const result=snapshot.parse(await operate({action:"overview",project,team},opts));
  if(result.project!==project||result.team!==(team??null))throw new Error("Autonomy scope mismatch.");
  return result;
}

function readInput(file:string):unknown {
  const info=statSync(file);
  if(!info.isFile()||info.size>4*1024*1024)throw new Error("Expected a JSON file of at most 4 MiB.");
  const contents=readFileSync(file,"utf8");
  try { return JSON.parse(contents); }
  catch { throw new Error("Invalid JSON input."); }
}

export function registerAutonomy(program:Command) {
  program.command("autonomy-coordinate").description("Preview routing for up to 20 explicit open tasks")
    .requiredOption("--file <file>","JSON project, optional team, coordinator and task_ids")
    .option("--apply","Assign once, rechecking ownership and recommendations before each write")
    .option("--cloud-host <origin>").option("--workspace <slug>")
    .action(async(opts:Destination & {file:string;apply?:boolean})=>{
      const {project,team,coordinator,task_ids}=batch.parse(readInput(opts.file));
      const scope={project,team};
      const board=routing.parse(await operate({...scope,action:"overview"},opts));
      if(board.project!==project || board.team!==(team??null) || board.coordinator!==coordinator)
        throw new Error("Select this coordinator in the exact project and team first.");
      if(opts.apply && board.level<2)throw new Error("Applying assignments requires level 2 or above.");
      const routes=board.routes.filter(r=>task_ids.includes(r.task_id));
      const skipped=[...new Set(task_ids)].filter(id=>!routes.some(r=>r.task_id===id));
      const applied:number[]=[];
      if(opts.apply)for(const {task_id,agent} of routes){
        try {
          await operate({...scope,action:"route",task_id,agent,coordinator},opts);
          applied.push(task_id);
        } catch {
          throw new Error("Stopped at #"+task_id+". Confirmed assignments: "+(applied.join(", ")||"none")+
            ". Inspect current owners before retrying.");
        }
      }
      console.log(JSON.stringify({dry_run:!opts.apply,routes,skipped,applied},null,2));
    });
  function register(name:string,description:string,run:(input:unknown,opts:Destination)=>Promise<unknown>) {
    program.command(name).description(description).requiredOption("--file <file>","JSON input")
      .option("--cloud-host <origin>","Signed-in Cloud HTTPS origin").option("--workspace <slug>","Cloud workspace")
      .action(async(opts:Destination & {file:string})=>{
        destination(opts);
        console.log(JSON.stringify(await run(readInput(opts.file),opts),null,2));
      });
  }
  register("autonomy","Read a project overview or apply an operator action",async(input,opts)=>
    operate(autonomyInput.parse(input),opts));
  register("autonomy-intake","Import bounded issue reports without executing their contents",async(input,opts)=>{
    const signals=await collectSignals(input);
    const requests=signals.map(s=>autonomyInput.parse({...s,action:"signal"}));
    for(const request of requests)await operate(request,opts);
    return {processed:requests.length};
  });
  register("autonomy-verify","Run one operator-approved local recipe and record its revision-bound result",async(raw,opts)=>{
    const dest=destination(opts);
    const input=z.object({
      project:z.string().min(1),team:z.string().optional(),task_id:z.number().int().positive(),
      config:z.string(),recipe:z.string(),cwd:z.string()
    }).strict().parse(raw);
    if(dest){
      const board=await operatorOverview(input,opts);
      if(!board.can_verify || board.level<3 || !board.tasks.some(t=>t.id===input.task_id))
        throw new Error("Owner access, an active scoped task and level 3 are required.");
    } else assertVerificationScope(input);
    const receipt=verificationReceipt.parse(await runVerification(input));
    if(dest)await cloudAutonomy(dest.host,dest.workspace,{...receipt,action:"receipt"});
    else recordVerification(receipt);
    if(!receipt.passed)process.exitCode=1;
    return receipt;
  });
}
