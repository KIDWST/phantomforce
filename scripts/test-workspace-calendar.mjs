import assert from 'node:assert/strict';
import {workspaceCalendarMonth,workspaceCalendarItems} from '../app/js/workspace-calendar.js';
import {projectCalendarEventView,projectCalendarDueTasksView,createProjectCalendarClient} from '../app/js/project-calendar.js';
import {calendarFixture,reservationFixture,tenant} from './test-project-calendar-client.mjs';
let checks=0;const check=(value,label)=>{assert(value,label);checks++;};
const month=workspaceCalendarMonth('2026-11','America/Chicago');
check(month.days.length===42&&month.days[0]==='2026-11-01'&&month.days[41]==='2026-12-12','month grid contains six real Sunday-first weeks');
check(month.from==='2026-11-01T05:00:00.000Z'&&month.to==='2026-12-01T06:00:00.000Z','provider window follows calendar timezone through daylight saving');
check(workspaceCalendarMonth('2028-02').last==='2028-03-01'&&workspaceCalendarMonth('2028-02').days.includes('2028-02-29'),'leap month retains real calendar dates');
for(const value of['bad','2026-13','2026-00']){assert.throws(()=>workspaceCalendarMonth(value));checks++;}
const status=calendarFixture('ready',[reservationFixture()]),december=workspaceCalendarMonth('2026-12');
const eventFeed={calendarId:status.settings.calendarId,calendarName:status.calendars[0].name,timezone:status.calendars[0].timezone,from:december.from,to:december.to,observedAt:'2026-12-09T15:00:00Z',events:[{id:status.reservations[0].providerEventId,title:'Exact Google event',start:status.reservations[0].start,end:status.reservations[0].end,allDay:false,htmlLink:'https://calendar.google.com/calendar/event?eid=synthetic'},{id:'all-day',title:'All-day Google event',start:'2026-12-20',end:'2026-12-22',allDay:true}],truncated:false,limit:500};
let view=projectCalendarEventView({...status,eventFeed},december.from,december.to);
check(view.eventFeed.events.length===2&&Object.isFrozen(view.eventFeed),'event feed is parsed, source-bound and immutable');
for(const change of[f=>f.calendarId='foreign',f=>f.from='2020-01-01T00:00:00Z',f=>f.timezone='UTC',f=>f.events.push({...f.events[0]}),f=>f.events[0].htmlLink='https://evil.invalid/event',f=>f.events[1].end='2026-12-20',f=>f.events[0].title='bad\u0000title']){const raw=structuredClone(eventFeed);change(raw);assert.throws(()=>projectCalendarEventView({...status,eventFeed:raw},december.from,december.to));checks++;}
const records=[{id:'original-plan',ws:tenant,title:'Internal shoot target',status:'briefing',due:'2026-12-18'},{id:'invalid',title:'Not dated',due:'2026-02-30'}],items=workspaceCalendarItems(records,status,eventFeed,december);
check(items.length===3&&items.filter(row=>row.source==='receipt').length===0,'verified saved receipt and exact Google provider ID are not duplicated');
check(items.some(row=>row.source==='plan'&&row.allDay&&row.note.includes('target date')),'internal work due dates never become invented event times');
const allDay=items.find(row=>row.id==='all-day');check(allDay.day==='2026-12-20'&&allDay.endDay==='2026-12-22','all-day exclusive provider end is preserved');
check(workspaceCalendarItems([],status,null,december).some(row=>row.source==='receipt'&&row.note.includes('last verified')),'saved reservation remains historical evidence when Google events are not pulled');
const calls=[],client=createProjectCalendarClient({getTenant:()=>tenant,getToken:()=> 'synthetic',getSessionId:()=> 'synthetic',getIdentity:()=> 'owner',eventTarget:new EventTarget(),fetcher:async(url,init)=>{calls.push({url,init});return Response.json({...status,eventFeed});}});
check(calls.length===0,'client creation does not pull providers');await client.events(december.from,december.to,3);
check(calls.length===1&&calls[0].url.endsWith('/events')&&calls[0].init.method==='POST'&&JSON.parse(calls[0].init.body).expectedVersion===3,'explicit event read pins native current version and exact month window');
await assert.rejects(client.events(december.from,'2027-06-01T00:00:00Z',3));checks++;client.destroy();
const dueTasks={ok:true,tenant_id:tenant,canManage:true,state:'ready',today:'2026-12-12',through:'2026-12-17',
  observedAt:'2026-12-12T14:00:00Z',truncated:false,tasks:[
    {id:'deliverable',title:'Convention Video',dueDate:'2026-12-17',daysLeft:5,shortForm:2,longForm:1},
    {id:'today',title:'Send final cut',dueDate:'2026-12-12',daysLeft:0,shortForm:null,longForm:null},
  ]};
const upcoming=projectCalendarDueTasksView(dueTasks);
check(upcoming.tasks[0].id==='today'&&upcoming.tasks[1].shortForm===2&&upcoming.tasks[1].longForm===1&&Object.isFrozen(upcoming.tasks[0]),'task read orders days and keeps known deliverable counts');
for(const change of[
  value=>value.today='2026-02-30',
  value=>value.tasks[0].daysLeft=6,
  value=>value.tasks[0].dueDate='2026-12-18',
  value=>value.tasks[0].shortForm=-1,
  value=>value.tasks.push({...value.tasks[0]}),
  value=>value.state='tasks_permission_required',
  value=>value.canManage=false,
]){
  const raw=structuredClone(dueTasks);
  change(raw);
  assert.throws(()=>projectCalendarDueTasksView(raw));
  checks++;
}
const taskCalls=[],taskClient=createProjectCalendarClient({getTenant:()=>tenant,getToken:()=> 'synthetic',getSessionId:()=> 'synthetic',getIdentity:()=> 'owner',eventTarget:new EventTarget(),fetcher:async(url,init)=>{taskCalls.push({url,init});return Response.json(dueTasks);}});
await taskClient.dueTasks();
await taskClient.dueTasks(true);
check(taskCalls.map(call=>call.url.split('/').at(-1)).join(' ')==='due-tasks due-tasks?refresh=1'&&taskCalls.every(call=>call.init.method==='GET'&&call.init.headers['x-phantomforce-business']===tenant),'automatic reads and explicit refresh use scoped GET');
taskClient.destroy();
console.log(JSON.stringify({ok:true,suite:'workspace-calendar',checks,syntheticOnly:true,providerCalls:0,calendarWrites:0}));
