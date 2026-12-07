/** Actual shell and Runtime source; fresh hidden loopback profile, no real APIs. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
const cwd=fileURLToPath(new URL('../',import.meta.url));
const output=execFileSync(process.execPath,['scripts/audit-workspace-completeness.mjs','--routes=runtime','--actions'],{cwd,encoding:'utf8',windowsHide:true,timeout:120_000});
const lines=output.trim().split(/\r?\n/u).map(line=>JSON.parse(line)),complete=lines.findLast(row=>row.complete);
assert.ok(complete?.artifacts,'Owned shell audit must return actual artifacts');
const report=JSON.parse(readFileSync(complete.artifacts+'/report.json','utf8')),rows=report.results;
let checks=0;const check=(value,label)=>{assert.ok(value,label);checks++;};
check(report.ok&&rows.length===2,'Internal owner Runtime exercised at exactly390/1440');
check(report.sourceDigest===report.finalSourceDigest,'App source stable during browser capture');
for(const row of rows){
 check(row.health==='rendered'&&row.overflow===0,'Actual Runtime view fits '+row.width);
 check(row.text.includes('Worker status sourceUnavailable')&&row.text.includes('Worker entriesUnknown')&&row.text.includes('Last status checkNot verified'),'Unavailable native read is unknown at '+row.width);
 check(row.text.includes('Workspace capabilities')&&row.text.includes('product capability definitions')&&row.text.includes('Defined')&&!row.text.includes('Setup ready'),'Static cards are definitions at '+row.width);
 check(!row.text.includes('isolated_audit_service_unavailable')&&!row.text.includes('Last evidence')&&!row.text.includes('GatewayDegraded'),'No raw failure, fake gateway health or browser-activity proof at '+row.width);
 check(row.actions.length===1&&row.actions[0].label==='Retry status'&&row.actions[0].result==='source-read-result-unchanged','Visible Retry performs a source read at '+row.width);
}
check(report.calls.every(call=>['GET','HEAD'].includes(call.method)),'Runtime audit uses no writes or service actions');
check(report.nativeServicesUsed===0&&report.providerRequests===0&&report.mutationsApplied===0,'No actual native/provider activity');
console.log(JSON.stringify({ok:true,checks,fixtureOnly:true,artifacts:complete.artifacts,realServiceActions:0}));
