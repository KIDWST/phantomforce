/** Trusted launcher child. Never accepts a boolean/CLI flag as recovery authority. */
import { isAbsolute,resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "dotenv";
import { readPinnedSocialBytes } from "../src/connectors/legacy-social-storage.js";
import type { WorkforceStartupPlan } from "../src/workforce/workforce-startup.js";
async function privateInput():Promise<unknown>{return new Promise((done,reject)=>{let text="";const timer=setTimeout(()=>reject(Error("input_timeout")),5000);process.stdin.setEncoding("utf8");process.stdin.on("data",part=>{text+=part;if(text.length>262144){clearTimeout(timer);reject(Error("input_bound"));}});process.stdin.on("end",()=>{clearTimeout(timer);try{done(JSON.parse(text));}catch{reject(Error("input"));}});process.stdin.on("error",reject);});}
async function main(){
  const args=process.argv.slice(2);if(args.length<3||args.length>4||args[0]!=="--env-file"||!isAbsolute(args[1]||"")||args[2]!=="--quiescent"||args[3]!==undefined&&args[3]!=="--recover")throw Error("arguments");
  const bytes=readPinnedSocialBytes(resolve(args[1]!),1024*1024);if(!bytes)throw Error("environment");let selected:Record<string,string>;try{selected=parse(new TextDecoder("utf8",{fatal:true}).decode(bytes));}finally{bytes.fill(0);}
  // The pinned selected file owns database selection for this disposable child.
  // Prisma captures these values at module evaluation; an inherited launcher
  // URL or JSON repository preference must never choose a different authority.
  for(const key of ["DATABASE_URL","PHANTOMFORCE_ACCESS_REPOSITORY"] as const){if(Object.hasOwn(selected,key))process.env[key]=selected[key];else delete process.env[key];}
  const env:Record<string,string|undefined>={...process.env,...selected};
  const {readWorkforceStartupPlan,runWorkforceStartupRecovery,workforceStartupPlanDigest}=await import("../src/workforce/workforce-startup.js");
  const {acquireWorkforceRecoveryLease,closeWorkforceRecoveryLease}=await import("../src/workforce/workforce-recovery-lease.js");
  if(!args[3]){console.log(JSON.stringify(await readWorkforceStartupPlan(env)));return;}
  const raw=await privateInput() as {authority?:unknown;plan?:WorkforceStartupPlan};if(!raw||!raw.plan||!raw.authority)throw Error("private_input");
  const plan=structuredClone(raw.plan),repoRoot=resolve(fileURLToPath(new URL("../..",import.meta.url))),lease=await acquireWorkforceRecoveryLease(raw.authority,{repoRoot,planDigest:workforceStartupPlanDigest(plan)});
  try{console.log(JSON.stringify(await runWorkforceStartupRecovery({env,repoRoot,lease,plan})));}finally{closeWorkforceRecoveryLease(lease);}
}
main().catch(()=>{console.log(JSON.stringify({version:1,complete:false,reason:"WORKFORCE_RECOVERY_REVIEW",roots:{definition:"",intake:"",graph:""},candidates:[],parentLocks:[],attention:1,fingerprint:"0".repeat(64)}));process.exitCode=1;});
