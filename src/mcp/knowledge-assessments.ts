const integer = {type:"integer",minimum:1,maximum:Number.MAX_SAFE_INTEGER};
const string = {type:"string"};
const scope = {
  project:{...string,minLength:1,maxLength:128,description:"Exact project, not a wildcard"},
  team:{...string,minLength:1,maxLength:128,description:"Omission means unteamed"},
  repo_id:{...string,minLength:1,maxLength:128},
};
const target = {...scope,key:{...string,minLength:1,maxLength:128},knowledge_version:integer};
const page = {limit:{...integer,maximum:50,default:20},budget_chars:{...integer,minimum:256,maximum:64000,default:8000}};
const object = (properties:Record<string,unknown>,required:string[]) => ({type:"object",additionalProperties:false,properties,required});

export const knowledgeAssessmentTools = [
  {name:"knowledge_assess",description:"Record an evidence-backed assessment of one exact knowledge revision. Required: current registered identity, writer expected_version, stable request_id and actual observation time. supported/disputed/stale need citations. A reported judgment is not independent verification, procedure approval or permission to act. Next: inspect all current assessments; another writer's concern is not erased by yours.",inputSchema:object({
    ...target,by_agent:{...string,minLength:1,maxLength:64},request_id:{...string,format:"uuid"},
    expected_version:{...integer,minimum:0,maximum:Number.MAX_SAFE_INTEGER-1},
    verdict:{enum:["supported","disputed","stale","inconclusive"]},
    method:{enum:["source_inspection","test_execution","review","provider_observation","other"]},
    summary:{...string,minLength:1,maxLength:480},observed_at:{...integer,minimum:0},
    evidence:{type:"array",maxItems:8,uniqueItems:true,items:object({
      source:{enum:["commit","task","review","test","message","user","agent","document","url","other"]},
      ref:{...string,minLength:1,maxLength:512},label:{...string,minLength:1,maxLength:120},
    },["source","ref"])},
  },["project","key","knowledge_version","by_agent","request_id","expected_version","verdict","method","summary","observed_at","evidence"])},
  {name:"knowledge_assessments",description:"Read current reported judgments or immutable history for an exact knowledge revision. Required: project/key/knowledge_version; omitted team/repo means NULL. by_agent only selects your writer_version, not other results. Current mode chooses each writer's latest correction before pagination. Next: use the returned writer_version for your own correction, or an exact assessment_id to expand history. Reported support never cancels another writer's dispute or stale warning.",annotations:{readOnlyHint:true},inputSchema:object({
    ...target,...page,by_agent:{...string,minLength:1,maxLength:64},history:{type:"boolean",default:false},
    before_id:integer,assessment_id:{...integer,description:"Exact historical report in this target; cannot combine with before_id"},
  },["project","key","knowledge_version"])},
  {name:"knowledge_assessment_changes",description:"Catch up on assessment-only writes with a separate handled cursor. Required: exact project/team and unchanged filters; omitted repo includes all repositories. key and knowledge_version must be supplied together. Returns bounded headers and exact expansion lookups, never full evidence. Next: expand relevant reports, compare current knowledge revision, and checkpoint only handled items. This history is not a current verdict; knowledge_changes alone does not include these events.",annotations:{readOnlyHint:true},inputSchema:object({
    ...scope,...page,repo_id:{...scope.repo_id,description:"Optional exact repository filter; omission includes all repositories"},
    key:target.key,knowledge_version:integer,after_cursor:{...integer,minimum:0,default:0},
  },["project"])},
];
