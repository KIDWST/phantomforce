/** The actual health registration + readiness callback, without server boot,
 * private configuration, credentials, workflow inventory, or real network. */
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import vm from "node:vm";
import ts from "typescript";
import Fastify from "fastify";
import {ACTION_SCHEMAS,FALCON_JOB_SCHEMAS} from "@phantomforce/contracts";

const source=await readFile(new URL("../src/index.ts",import.meta.url),"utf8"),ast=ts.createSourceFile("index.ts",source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
function variable(name:string){const found=ast.statements.filter(node=>ts.isVariableStatement(node)&&node.declarationList.declarations.some(row=>ts.isIdentifier(row.name)&&row.name.text===name));assert.equal(found.length,1,`Actual ${name} declaration must remain discoverable`);return found[0].getText(ast);}
const routes=ast.statements.filter(node=>ts.isExpressionStatement(node)&&ts.isCallExpression(node.expression)&&ts.isPropertyAccessExpression(node.expression.expression)&&node.expression.expression.expression.getText(ast)==="app"&&node.expression.expression.name.text==="get"&&ts.isStringLiteral(node.expression.arguments[0])&&node.expression.arguments[0].text==="/health");
assert.equal(routes.length,1,"The actual public health route must remain discoverable");
const code=ts.transpileModule([variable("workforceMaintenanceGeneration"),variable("workforceMaintenanceReady"),routes[0].getText(ast)].join("\n"),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
const script=new vm.Script(code,{filename:"actual-workforce-health.js"}),generation="123e4567-e89b-42d3-a456-426614174000",otherGeneration="123e4567-e89b-42d3-a456-426614174001",commit="a".repeat(40),contractsHash="b".repeat(64),privatePath="G:\\synthetic-private-workforce",privateId="synthetic-private-activation";
let checks=0,externalCalls=0;
const equal=(actual:unknown,expected:unknown,message:string)=>{assert.deepEqual(actual,expected,message);checks++;};
const scenarios:Array<{name:string;ready?:string;generation?:string;change?:Record<string,string|undefined>;expected:boolean}>=[
  {name:"valid original startup",ready:"true",generation,expected:true},
  {name:"explicitly paused startup",ready:"false",generation,expected:false},
  {name:"missing readiness flag",generation,expected:false},
  {name:"missing original generation",ready:"true",expected:false},
  {name:"malformed generation",ready:"true",generation:"workforce-paused",expected:false},
  {name:"wrong UUID version",ready:"true",generation:"123e4567-e89b-12d3-a456-426614174000",expected:false},
  {name:"noncanonical readiness flag",ready:"TRUE",generation,expected:false},
  {name:"changed valid generation",ready:"true",generation,change:{PHANTOMFORCE_WORKFORCE_MAINTENANCE_GENERATION:otherGeneration},expected:false},
  {name:"removed generation",ready:"true",generation,change:{PHANTOMFORCE_WORKFORCE_MAINTENANCE_GENERATION:undefined},expected:false},
  {name:"late generation cannot replace a missing original",ready:"true",change:{PHANTOMFORCE_WORKFORCE_MAINTENANCE_GENERATION:generation},expected:false},
  {name:"readiness lost after capture",ready:"true",generation,change:{PHANTOMFORCE_WORKFORCE_MAINTENANCE_READY:"false"},expected:false},
];
for(const scenario of scenarios){
  const app=Fastify({logger:false}),env:Record<string,string|undefined>={PHANTOMFORCE_CONTRACTS_HASH:contractsHash,PHANTOMFORCE_WORKFORCE_MAINTENANCE_READY:scenario.ready,PHANTOMFORCE_WORKFORCE_MAINTENANCE_GENERATION:scenario.generation,PHANTOMFORCE_WORK_GRAPH_DIR:privatePath,PHANTOMFORCE_SYNTHETIC_ACTIVATION:privateId};
  try{
    script.runInNewContext({app,process:{env},runningCommit:commit,ACTION_SCHEMAS,FALCON_JOB_SCHEMAS,fetch:()=>{externalCalls++;throw Error("No network is authorized by health");}},{timeout:1000});
    Object.assign(env,scenario.change||{});
    const response=await app.inject({method:"GET",url:"/health"}),body=response.json();
    equal(response.statusCode,200,`${scenario.name}: health remains available`);
    equal(body.workforceStartupReady,scenario.expected,`${scenario.name}: actual captured startup guard is reported truthfully`);
    equal([body.ok,body.service,body.commit,body.contractsSourceHash],[true,"phantomforce-server",commit,contractsHash],`${scenario.name}: core health provenance is preserved independently`);
    equal(body.contracts,{actions:Object.keys(ACTION_SCHEMAS),falconJobs:Object.keys(FALCON_JOB_SCHEMAS)},`${scenario.name}: health advertises the actual built contracts`);
    equal(body.contracts.actions.includes("intake.review"),true,`${scenario.name}: typed intake review is advertised`);
    equal(Object.keys(body).sort(),["ok","service","commit","contractsSourceHash","workforceStartupReady","contracts"].sort(),`${scenario.name}: no private inventory or additional authority metadata appears`);
    equal([generation,otherGeneration,privatePath,privateId].some(value=>response.body.includes(value)),false,`${scenario.name}: generation, paths and private IDs never escape`);
  }finally{await app.close();}
}
equal(externalCalls,0,"Health performs no external request or workflow action");
console.log(`Workforce health: ${checks} actual-handler HTTP/startup/privacy checks passed; synthetic environment only.`);
