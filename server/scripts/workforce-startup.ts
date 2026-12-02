/** Trusted launcher child. Never accepts a boolean/CLI flag as recovery authority. */
import { isAbsolute,resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "dotenv";
import { readPinnedSocialBytes } from "../src/connectors/legacy-social-storage.js";
import { readWorkforceStartupPlan,runWorkforceStartupRecovery,workforceStartupPlanDigest,type WorkforceStartupPlan } from "../src/workforce/workforce-startup.js";
import { acquireWorkforceRecoveryLease,closeWorkforceRecoveryLease } from "../src/workforce/workforce-recovery-lease.js";
async function privateInput():Promise<unknown>{return new Promise((done,reject)=>{let text="";const timer=setTimeout(()=>reject(Error("input_timeout")),5000);process.stdin.setEncoding("utf8");process.stdin.on("data",part=>{text+=part;if(text.length>262144){clearTimeout(timer);reject(Error("input_bound"));}});process.stdin.on("end",()=>{clearTimeout(timer);try{done(JSON.parse(text));}catch{reject(Error("input"));}});process.stdin.on("error",reject);});}
async function main(){
  const args=process.argv.slice(2);if(args.length<3||args.length>4||args[0]!=="--env-file"||!isAbsolute(args[1]||"")||args[2]!=="--quiescent"||args[3]!==undefined&&args[3]!=="--recover")throw Error("arguments");
  const bytes=readPinnedSocialBytes(resolve(args[1]!),1024*1024);if(!bytes)throw Error("environment");let env:Record<string,string|undefined>;try{env={...process.env,...parse(new TextDecoder("utf8",{fatal:true}).decode(bytes))};}finally{bytes.fill(0);}
  if(!args[3]){console.log(JSON.stringify(await readWorkforceStartupPlan(env)));return;}
  const raw=await privateInput() as {authority?:unknown;plan?:WorkforceStartupPlan};if(!raw||!raw.plan||!raw.authority)throw Error("private_input");
  const plan=structuredClone(raw.plan),repoRoot=resolve(fileURLToPath(new URL("../..",import.meta.url))),lease=await acquireWorkforceRecoveryLease(raw.authority,{repoRoot,planDigest:workforceStartupPlanDigest(plan)});
  try{console.log(JSON.stringify(await runWorkforceStartupRecovery({env,repoRoot,lease,plan})));}finally{closeWorkforceRecoveryLease(lease);}
}
main().catch(()=>{console.log(JSON.stringify({version:1,complete:false,reason:"WORKFORCE_RECOVERY_REVIEW",roots:{definition:"",intake:"",graph:""},candidates:[],parentLocks:[],attention:1,fingerprint:"0".repeat(64)}));process.exitCode=1;});
