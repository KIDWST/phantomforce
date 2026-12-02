/** Actual startup CLI, default authority and Prisma runtime. Only the Prisma
 * client transport is intercepted; no real .env, database or provider is read. */
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtemp,readFile,writeFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {dirname,join,relative,resolve,isAbsolute} from "node:path";
import {fileURLToPath,pathToFileURL} from "node:url";

const temporary=await mkdtemp(join(tmpdir(),"pf-workforce-cli-env-")),repo=fileURLToPath(new URL("../..",import.meta.url)),loader=fileURLToPath(new URL("../../node_modules/tsx/dist/loader.mjs",import.meta.url)),cli=fileURLToPath(new URL("./workforce-startup.ts",import.meta.url)),seed=fileURLToPath(new URL("./test-workforce-startup.ts",import.meta.url)),prismaRuntime=pathToFileURL(fileURLToPath(new URL("../src/access/prisma-runtime.ts",import.meta.url))).href;
const selectedUrl="postgresql://fixture.invalid/selected-authority",staleUrl="postgresql://fixture.invalid/stale-authority";let checks=0;
const equal=(actual:unknown,expected:unknown,message:string)=>{assert.deepEqual(actual,expected,message);checks++;};
const baseEnv:NodeJS.ProcessEnv={SystemRoot:process.env.SystemRoot,PATH:dirname(process.execPath),TEMP:temporary,TMP:temporary,NODE_ENV:"test",PHANTOMFORCE_SKIP_SERVER_DOTENV:"true"};
const execute=(args:string[],env:NodeJS.ProcessEnv)=>spawnSync(process.execPath,["--no-warnings","--import",pathToFileURL(loader).href,...args],{cwd:temporary,env,windowsHide:true,encoding:"utf8",timeout:15000,maxBuffer:262144});
try{
  // This existing fixture installs synthetic source/activation data, then exits
  // inside the real graph gate. The CLI under test receives NO injected authority.
  const seedRoot=join(temporary,"pf-source"),seeded=execute([seed,"--seed",seedRoot,"before"],baseEnv);equal(seeded.status,77,"A real recipe crash fixture exists for default standing-authority inspection: "+seeded.stderr);
  const fixture=JSON.parse(await readFile(join(seedRoot,"fixture.json"),"utf8")),sourceEnvironment=await readFile(fixture.envFile,"utf8"),hook=join(temporary,"prisma-intercept.mjs");
  await writeFile(hook,`
import {registerHooks,syncBuiltinESMExports} from 'node:module';
import {appendFileSync} from 'node:fs';
import net from 'node:net';
import tls from 'node:tls';
const trace=process.env.PF_SYNTHETIC_TRACE,expectedUrl=JSON.parse(process.env.PF_SYNTHETIC_DATABASE)??undefined,expectedMode=JSON.parse(process.env.PF_SYNTHETIC_REPOSITORY)??undefined;
const record=value=>appendFileSync(trace,JSON.stringify(value)+'\\n');
const selected=()=>({databaseSelected:process.env.DATABASE_URL===expectedUrl,repositorySelected:process.env.PHANTOMFORCE_ACCESS_REPOSITORY===expectedMode});
globalThis.__pfWorkforceRecord=record;globalThis.__pfWorkforceSelection=selected;
const blocked=()=>{record({event:'blocked-network'});throw Error('No network is authorized by this fixture');};
globalThis.fetch=blocked;net.connect=blocked;net.createConnection=blocked;net.Socket.prototype.connect=blocked;tls.connect=blocked;syncBuiltinESMExports();
let runtimeLoaded=false;
const fakeSource=\`
const record=globalThis.__pfWorkforceRecord,selection=globalThis.__pfWorkforceSelection;
record({event:'prisma-module',...selection()});
export const Prisma={};
export class PrismaClient{
 constructor(){record({event:'construct',...selection()});}
 user={findUnique:async query=>{record({event:'standing-user',exactUser:query.where.id==='fixture-workforce-owner'});return {id:'fixture-workforce-owner',memberships:[{orgId:'client-chicagoshots',role:'owner',org:{clientAccess:null}}]};}};
 orgPlan={findUnique:async()=>({planKey:'internal',status:'active',trialEndsAt:null,graceUntil:null,overrides:null})};
 org={findUnique:async()=>({createdAt:new Date('2026-01-01T00:00:00Z')})};
}\`;
registerHooks({resolve(specifier,context,next){if(specifier==='@prisma/client')return {url:'pf-synthetic-prisma:client',shortCircuit:true};return next(specifier,context);},load(url,context,next){if(url==='pf-synthetic-prisma:client')return {format:'module',source:fakeSource,shortCircuit:true};if(url.includes('/.prisma/')||url.includes('/@prisma/client/'))throw Error('Real Prisma transport is forbidden');if(url.split('?')[0]===${JSON.stringify(prismaRuntime)})runtimeLoaded=true;if(url.split('?')[0].endsWith('/workforce-authority.ts'))record({event:'authority-module',...selected()});return next(url,context);}});
process.once('beforeExit',async()=>{if(!runtimeLoaded){record({event:'actual-runtime-not-loaded'});return;}const runtime=await import(${JSON.stringify(prismaRuntime)});record({event:'actual-runtime',configured:runtime.prismaConfigured,forceJson:runtime.forceJsonRepository,usePrisma:runtime.usePrisma});});
`);
  const cases:Array<{name:string;selectedDatabase?:string;selectedRepository?:string;inheritedDatabase?:string;inheritedRepository?:string;configured:boolean;json:boolean;usable:boolean}>=[
    {name:"file-only database",selectedDatabase:selectedUrl,configured:true,json:false,usable:true},
    {name:"stale inherited database and JSON mode",selectedDatabase:selectedUrl,inheritedDatabase:staleUrl,inheritedRepository:"json-file",configured:true,json:false,usable:true},
    {name:"explicit selected database repository",selectedDatabase:selectedUrl,selectedRepository:"prisma",inheritedDatabase:staleUrl,inheritedRepository:"json-file",configured:true,json:false,usable:true},
    {name:"selected JSON repository",selectedDatabase:selectedUrl,selectedRepository:"json-file",inheritedDatabase:staleUrl,inheritedRepository:"prisma",configured:true,json:true,usable:false},
    {name:"missing selected database never borrows stale parent",inheritedDatabase:staleUrl,inheritedRepository:"prisma",configured:false,json:false,usable:false},
    {name:"explicitly empty database remains unavailable",selectedDatabase:"",inheritedDatabase:staleUrl,inheritedRepository:"json-file",configured:false,json:false,usable:false},
  ];
  for(let index=0;index<cases.length;index++){
    const row=cases[index],envFile=join(temporary,`selected-${index}.env`),trace=join(temporary,`trace-${index}.jsonl`);
    await writeFile(envFile,sourceEnvironment+"\n"+(row.selectedDatabase!==undefined?"DATABASE_URL="+row.selectedDatabase+"\n":"")+(row.selectedRepository!==undefined?"PHANTOMFORCE_ACCESS_REPOSITORY="+row.selectedRepository+"\n":""));
    const env:NodeJS.ProcessEnv={...baseEnv,PF_SYNTHETIC_TRACE:trace,PF_SYNTHETIC_DATABASE:JSON.stringify(row.selectedDatabase??null),PF_SYNTHETIC_REPOSITORY:JSON.stringify(row.selectedRepository??null)};
    if(row.inheritedDatabase!==undefined)env.DATABASE_URL=row.inheritedDatabase;if(row.inheritedRepository!==undefined)env.PHANTOMFORCE_ACCESS_REPOSITORY=row.inheritedRepository;
    // JSON null expresses absence to the isolated interceptor without serializing
    // any real configuration. The actual CLI still reads its pinned selected file.
    const child=execute(["--import",pathToFileURL(hook).href,cli,"--env-file",envFile,"--quiescent"],env);
    equal(child.status,0,`${row.name}: actual CLI inspection completes`);const plan=JSON.parse(child.stdout.trim()),events=(await readFile(trace,"utf8")).trim().split(/\r?\n/u).map(line=>JSON.parse(line));
    const modules=events.filter(event=>event.event==="prisma-module");equal(modules.length,1,`${row.name}: default authority loads the intercepted client exactly once`);
    equal(events.find(event=>event.event==="authority-module"),{event:"authority-module",databaseSelected:true,repositorySelected:true},`${row.name}: selectors are fixed before any authority module can load`);
    equal(modules[0].databaseSelected,true,`${row.name}: selected file wins before Prisma module evaluation`);equal(modules[0].repositorySelected,true,`${row.name}: selected repository mode wins before Prisma module evaluation`);
    equal(events.find(event=>event.event==="actual-runtime"),{event:"actual-runtime",configured:row.configured,forceJson:row.json,usePrisma:row.usable},`${row.name}: actual Prisma runtime resolves the selected database and repository`);
    equal(events.filter(event=>event.event==="construct").length,row.usable?1:0,`${row.name}: only the selected database-backed mode constructs a client`);
    equal(plan.candidates.length,row.usable?1:0,`${row.name}: default standing authority determines the actual recovery candidate`);
    equal(plan.reason,row.usable?"WORKFORCE_RECOVERY_REQUIRED":"WORKFORCE_RECOVERY_REVIEW",`${row.name}: absent authority remains paused`);
    equal(events.some(event=>event.event==="standing-user"),row.usable,`${row.name}: current-user verification uses default authority rather than a fixture authorizer`);
    equal(events.filter(event=>event.event==="blocked-network").length,0,`${row.name}: no real database or provider transport is attempted`);
    equal([selectedUrl,staleUrl].some(value=>(child.stdout+child.stderr+JSON.stringify(events)).includes(value)),false,`${row.name}: database selector values never appear in output or verification traces`);
  }
  const invalidFile=join(temporary,"invalid-selected.env"),invalidTrace=join(temporary,"invalid-environment.jsonl");await writeFile(invalidFile,Buffer.from([0xc3,0x28,0x0a]));
  const invalid=execute(["--import",pathToFileURL(hook).href,cli,"--env-file",invalidFile,"--quiescent"],{...baseEnv,DATABASE_URL:staleUrl,PF_SYNTHETIC_TRACE:invalidTrace,PF_SYNTHETIC_DATABASE:JSON.stringify(null),PF_SYNTHETIC_REPOSITORY:JSON.stringify(null)});
  equal(invalid.status,1,"Invalid pinned environment bytes fail before authority initialization");
  const invalidEvents=(await readFile(invalidTrace,"utf8")).trim().split(/\r?\n/u).map(line=>JSON.parse(line));equal(invalidEvents,[{event:"actual-runtime-not-loaded"}],"Invalid selected bytes load neither authority nor Prisma and cannot borrow an inherited database");
  equal(JSON.parse(invalid.stdout.trim()).reason,"WORKFORCE_RECOVERY_REVIEW","Invalid configuration preserves the unavailable recovery outcome");
  console.log(`Workforce startup environment: ${checks} actual CLI/default-authority/Prisma-selection checks passed; no real environment or network.`);
}finally{
  const tail=relative(resolve(tmpdir()),resolve(temporary));assert.ok(tail&&!tail.startsWith("..")&&!isAbsolute(tail)&&temporary.includes("pf-workforce-cli-env-"));await rm(temporary,{recursive:true,force:true});
}
