/* Actual dashboard signal logic; synthetic cached summaries only. */
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createContext,runInContext} from 'node:vm';
const source=readFileSync(new URL('../app/js/main.js',import.meta.url),'utf8');
const start=source.indexOf('function followUpsCard() {'),end=source.indexOf('\nfunction interactionsCard()',start);
assert(start>=0&&end>start);
let pulse,checks=0;
const context=createContext({cachedOrganizationPulse:()=>pulse});runInContext(source.slice(start,end),context);
for(const [value,text]of[[undefined,'Not checked'],[{managedGrowth:{available:false,followUpsDue:0}},'Not checked'],[{managedGrowth:{available:true,followUpsDue:0}},'None due'],[{managedGrowth:{available:true,followUpsDue:3}},'3 due'],[{managedGrowth:{available:true,followUpsDue:-1}},'Not checked'],[{managedGrowth:{available:true,followUpsDue:'3'}},'Not checked']]){
 pulse=value;const card=runInContext('followUpsCard()',context);
 assert.equal(card.value,text);assert.equal(card.open,'leads');assert.equal(card.label,'Client follow-ups');checks++;
}
assert(!source.includes('draft one in Bookings'));checks++;
console.log(JSON.stringify({ok:true,suite:'internal-dashboard-purpose',checks,fixtureOnly:true,mutations:0}));
