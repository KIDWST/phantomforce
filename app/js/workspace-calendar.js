import {renderWorkspaceCalendarTasks} from './workspace-calendar-tasks.js?v=phantom-live-20261212-297';
import {renderDueTaskNotifications} from './due-task-notifications.js?v=phantom-live-20261212-297';
import {createProjectCalendarClient,renderProjectCalendarConnection,projectCalendarTimeChoices} from './project-calendar.js?v=phantom-live-20261212-297';
import {projectOwnerEscape as esc} from './project-owner-client.js?v=phantom-live-20261212-297';
const mounted=new WeakMap(),EVENTS=['pf:business-switch-start','pf:session-change','pagehide'];
const date=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/u.test(value)&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value;
const add=(day,amount)=>new Date(Date.parse(day+'T12:00:00Z')+amount*86400000).toISOString().slice(0,10);
const zonedDay=(instant,zone)=>{const p=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date(instant)).map(v=>[v.type,v.value]));return `${p.year}-${p.month}-${p.day}`;};
export function workspaceCalendarMonth(month,zone='America/Chicago'){
  const first=month+'-01';if(!date(first))throw Error('Choose a valid month.');
  const next=new Date(Date.parse(first+'T12:00:00Z'));next.setUTCMonth(next.getUTCMonth()+1);const last=next.toISOString().slice(0,10),start=add(first,-new Date(first+'T12:00:00Z').getUTCDay()),days=Array.from({length:42},(_,i)=>add(start,i)),a=projectCalendarTimeChoices(first+'T00:00',zone),b=projectCalendarTimeChoices(last+'T00:00',zone);
  if(a.length!==1||b.length!==1)throw Error('This calendar month has an unsupported midnight transition.');
  return{month,first,last,days,from:new Date(a[0].instant).toISOString(),to:new Date(b[0].instant).toISOString(),label:new Intl.DateTimeFormat('en-US',{month:'long',year:'numeric',timeZone:'UTC'}).format(new Date(first+'T12:00:00Z'))};
}
export function workspaceCalendarItems(records,status,feed,month,zone='America/Chicago'){
  const rows=[];
  for(const record of records||[]){const due=String(record.due||'').slice(0,10);if(date(due))rows.push({key:'plan:'+record.id,id:record.id,title:record.title||'Untitled work',day:due,endDay:add(due,1),allDay:true,source:'plan',note:'Internal target date · '+String(record.status||'draft').replaceAll('-',' '),record});}
  const ids=new Set(feed?.events.map(row=>row.id)||[]);
  for(const row of feed?.events||[])rows.push({...row,key:'google:'+row.id,source:'google',day:row.allDay?row.start:zonedDay(row.start,zone),endDay:row.allDay?row.end:add(zonedDay(Date.parse(row.end)-1,zone),1),note:row.allDay?'Google · all day':'Google Calendar'});
  for(const row of status?.reservations||[]){if(row.status==='confirmed'&&ids.has(row.providerEventId))continue;rows.push({...row,key:'receipt:'+row.id,source:'receipt',title:'Saved project reservation',day:zonedDay(row.start,zone),endDay:add(zonedDay(Date.parse(row.end)-1,zone),1),allDay:false,note:row.status==='confirmed'?'Saved receipt · last verified '+new Date(row.verifiedAt).toLocaleDateString():'Saved attempt · '+row.status});}
  return rows.filter(row=>row.day<month.last&&row.endDay>month.first).sort((a,b)=>a.day.localeCompare(b.day)||String(a.start||'').localeCompare(String(b.start||''))||a.title.localeCompare(b.title));
}
function styles(root){const doc=root.ownerDocument;if(!doc?.head)return;for(const name of ['workspace-calendar','project-calendar','project-review']){const href=new URL(`../${name}.css?v=phantom-live-20261212-297`,import.meta.url).href;if(![...doc.head.querySelectorAll('link[rel=stylesheet]')].some(link=>link.href===href)){const link=doc.createElement('link');link.rel='stylesheet';link.href=href;doc.head.append(link);}}}
export function renderWorkspaceCalendar(root,options){
  mounted.get(root)?.destroy();styles(root);let disposed=false,client,connection,tasks,notifications,native=null,nativeVerified=false,nativeError='',feed=null,pulling=false,error='',month='',selected='',view='month',sequence=0;
  const scope=()=>JSON.stringify([options.getTenant(),options.getToken?.()||'',options.getSessionId?.()||'',options.getIdentity?.()||'']),captured=scope(),target=options.eventTarget??globalThis.window;
  const active=()=>!disposed&&mounted.get(root)===controller&&(options.isActive?.()??true)&&scope()===captured;
  const controller={active,update:()=>paint(),refresh(){if(!active()){controller.destroy();return;}paint();return connection.refresh();},destroy(){if(disposed)return;disposed=true;sequence++;client?.destroy();connection?.destroy();notifications?.destroy();tasks?.destroy();feed=native=null;EVENTS.forEach(event=>target?.removeEventListener(event,controller.destroy));if(mounted.get(root)===controller){mounted.delete(root);root.replaceChildren();}}};mounted.set(root,controller);
  root.innerHTML='<section class="workspace-calendar" data-workspace-calendar><header class="wcal-heading" data-wcal-heading></header><div data-wcal-task-mount></div><div data-wcal-view></div><details class="wcal-connection" data-wcal-connection><summary>Google Calendar connection</summary><div data-wcal-connection-mount></div></details></section>';
  const heading=root.querySelector('[data-wcal-heading]'),body=root.querySelector('[data-wcal-view]'),disclosure=root.querySelector('[data-wcal-connection]');
  function invalidate(reason){if(disposed||mounted.get(root)!==controller)return;const current=active();controller.destroy();if(current){if(reason?.kind==='authority')options.onDenied?.(reason);else options.onInvalidate?.(reason);}}
  const shared={...options,isActive:active,onDenied:reason=>invalidate({...reason,kind:'authority'}),onInvalidate:invalidate};
  const zone=()=>native?.calendars.find(row=>row.id===native.settings.calendarId)?.timezone||'America/Chicago';
  const today=()=>zonedDay(options.now?.()??Date.now(),zone());
  const currentFeed=()=>feed&&native?.settings.calendarId===feed.calendarId&&feed.from===workspaceCalendarMonth(month,zone()).from&&feed.to===workspaceCalendarMonth(month,zone()).to?feed:null;
  function revealConnection() {
    disclosure.open = true;
    disclosure.scrollIntoView({block:'start',behavior:'auto'});
  }
  function openTaskConnection() {
    if (connection.canConnectTasks()) {
      disclosure.open = true;
      void connection.connectTasks().then(opened => { if (active() && !opened) revealConnection(); });
    } else revealConnection();
  }
  function move(amount){const d=new Date(month+'-01T12:00:00Z');d.setUTCMonth(d.getUTCMonth()+amount);month=d.toISOString().slice(0,7);selected=month+'-01';error='';paint();}
  function rowMarkup(row){const clock=row.allDay?'All day / target date':new Intl.DateTimeFormat(undefined,{timeZone:zone(),hour:'numeric',minute:'2-digit'}).format(new Date(row.start))+' – '+new Intl.DateTimeFormat(undefined,{timeZone:zone(),hour:'numeric',minute:'2-digit'}).format(new Date(row.end));return `<article class="wcal-item wcal-${row.source}"><span class="wcal-item-kind">${esc(clock)}</span><div><h4>${esc(row.title||'Untitled Google event')}</h4><p>${esc(row.note)}</p>${row.location?`<p>${esc(row.location)}</p>`:''}</div>${row.source==='plan'&&options.onOpenRecord?`<button type="button" class="business-button" data-wcal-record="${esc(row.id)}">Open plan</button>`:row.htmlLink?`<a class="business-button" href="${esc(row.htmlLink)}" target="_blank" rel="noopener noreferrer">Open in Google</a>`:''}</article>`;}
  function paint(){
    if(!active()){controller.destroy();return;}month||=today().slice(0,7);selected||=today();let bounds;try{bounds=workspaceCalendarMonth(month,zone());}catch(e){body.textContent=e.message;return;}
    const records=(options.getRecords?.()||[]).filter(row=>row.ws===options.getTenant()||row.tenantId===options.getTenant()),items=workspaceCalendarItems(records,native,currentFeed(),bounds,zone()),days=new Map(bounds.days.map(day=>[day,items.filter(row=>row.day<=day&&row.endDay>day)])),dayRows=days.get(selected)||[],recordState=options.getRecordsState?.()||'ready',google=currentFeed(),owned=native?.calendars.find(row=>row.id===native.settings.calendarId);
    heading.innerHTML=`<div><p class="business-eyebrow">ChicagoShots / Work calendar</p><h1>Calendar</h1><p>${esc(zone())} · internal work and your selected Google calendar</p></div><div class="pb-actions"><button type="button" class="business-button" data-wcal-connect>Google connection</button>${options.onCreatePlan?'<button type="button" class="business-button business-button-primary" data-wcal-create>New shoot plan</button>':''}</div>`;
     body.innerHTML=`<div class="wcal-source" role="status"><span>${nativeError?'Google connection could not be verified':native&&!nativeVerified?'Google connection needs checking':native?native.state==='ready'?'Google connected · '+esc(owned.name):native.state==='configuration_required'?'Google application setup required':native.connection?'Google connected · select an owned calendar':'Google Calendar not connected':'Checking native Google connection…'}</span><button type="button" class="business-button" data-wcal-pull${!nativeVerified||!native?.canManage||native.state!=='ready'||pulling?' disabled':''}>${pulling?'Pulling Google events…':'Pull Google events'}</button></div><p class="business-muted wcal-coverage">${google?`${google.events.length} Google events loaded for ${esc(bounds.label)} · checked ${esc(new Date(google.observedAt).toLocaleString())}${google.truncated?' · Partial: more events may exist.':''}`:'Google events have not been pulled for this month. A blank day does not establish availability.'}${recordState!=='ready'?' Internal work records are not verified.':''}${native?.counts.nextOffset!==null&&native?.counts.nextOffset!==undefined?' Only the loaded page of saved reservation receipts is shown.':''}</p>${error?`<p class="business-alert" role="alert">${esc(error)}</p>`:''}<div class="wcal-toolbar"><div class="pb-actions"><button type="button" class="business-button" data-wcal-prev aria-label="Previous month">Previous</button><button type="button" class="business-button" data-wcal-today>Today</button><button type="button" class="business-button" data-wcal-next aria-label="Next month">Next</button></div><h2>${esc(bounds.label)}</h2><div class="pb-actions" role="group" aria-label="Calendar view"><button type="button" class="business-button" data-wcal-view="month" aria-pressed="${view==='month'}">Month</button><button type="button" class="business-button" data-wcal-view="agenda" aria-pressed="${view==='agenda'}">Agenda</button></div></div><div class="wcal-legend"><span>Google event</span><span>Internal target date</span><span>Saved reservation receipt</span></div>${view==='month'?`<div class="wcal-weekdays" aria-hidden="true">${['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map(day=>`<span>${day}</span>`).join('')}</div><div class="wcal-days" role="group" aria-label="${esc(bounds.label)} dates">${bounds.days.map(day=>{const rows=days.get(day)||[];return `<button type="button" class="wcal-day${day.slice(0,7)!==month?' is-outside':''}${day===today()?' is-today':''}" data-wcal-day="${day}" aria-pressed="${day===selected}" aria-label="${day}, ${rows.length} loaded items"><b>${Number(day.slice(-2))}</b><span class="wcal-day-items">${rows.slice(0,2).map(row=>`<span class="wcal-day-item wcal-${row.source}">${esc(row.title||'Untitled event')}</span>`).join('')}${rows.length>2?`<span>+${rows.length-2} more</span>`:''}</span>${rows.length?`<span class="wcal-day-count">${rows.length}<span class="business-sr-only"> loaded items</span></span>`:''}</button>`;}).join('')}</div><section class="wcal-agenda" aria-label="Selected day"><h3>${esc(selected)}</h3>${dayRows.length?dayRows.map(rowMarkup).join(''):'<p class="business-muted">No loaded items on this day. Check the Google pull status above.</p>'}</section>`:`<section class="wcal-agenda"><h3>Loaded agenda · ${esc(bounds.label)}</h3>${items.length?items.map(row=>`<div class="wcal-agenda-date">${esc(row.day)}</div>${rowMarkup(row)}`).join(''):'<p class="business-muted">No loaded items for this month. Google connection and pull status are shown above.</p>'}</section>`}`;
    if(heading.querySelector('[data-wcal-create]'))heading.querySelector('[data-wcal-create]').disabled=!(options.canCreatePlan?.()??true);
    body.querySelector('[data-wcal-prev]').onclick=()=>move(-1);body.querySelector('[data-wcal-next]').onclick=()=>move(1);body.querySelector('[data-wcal-today]').onclick=()=>{month=today().slice(0,7);selected=today();paint();};heading.querySelector('[data-wcal-connect]').onclick=revealConnection;body.querySelector('[data-wcal-pull]').onclick=()=>void pull();heading.querySelector('[data-wcal-create]')?.addEventListener('click',()=>{if(active())options.onCreatePlan?.();});body.querySelectorAll('[data-wcal-view]').forEach(button=>button.onclick=()=>{view=button.dataset.wcalView;paint();});body.querySelectorAll('[data-wcal-day]').forEach(button=>{button.onclick=()=>{selected=button.dataset.wcalDay;paint();body.querySelector(`[data-wcal-day="${selected}"]`)?.focus({preventScroll:true});};button.onkeydown=event=>{const delta={ArrowLeft:-1,ArrowRight:1,ArrowUp:-7,ArrowDown:7}[event.key];if(!delta)return;const next=add(button.dataset.wcalDay,delta);if(!bounds.days.includes(next))return;event.preventDefault();selected=next;paint();body.querySelector(`[data-wcal-day="${selected}"]`)?.focus({preventScroll:true});};});body.querySelectorAll('[data-wcal-record]').forEach(button=>button.onclick=()=>{if(active()){const row=records.find(row=>row.id===button.dataset.wcalRecord);if(row)options.onOpenRecord?.(row);}});
  }
  async function pull(){if(!active()||pulling||!nativeVerified||!native?.canManage||native.state!=='ready')return;const own=++sequence,identity=native.settings.calendarId,bounds=workspaceCalendarMonth(month,zone());pulling=true;error='';paint();try{const result=await client.events(bounds.from,bounds.to,native.version);if(!active()||own!==sequence)return;if(result.settings.calendarId!==identity)throw Error('The selected calendar changed. Check its connection before pulling.');native=result;feed=result.eventFeed;await connection.refresh();}catch(e){if(active()&&own===sequence)error=e.message;}finally{if(active()&&own===sequence){pulling=false;paint();}}}
  EVENTS.forEach(event=>target?.addEventListener(event,controller.destroy));
  client = createProjectCalendarClient(shared);
  tasks = renderWorkspaceCalendarTasks(root.querySelector('[data-wcal-task-mount]'), {
    isActive: active,
    loadTasks: client.dueTasks,
    onConnect: openTaskConnection,
    onStateChanged: () => notifications?.update(),
  });
  connection = renderProjectCalendarConnection(root.querySelector('[data-wcal-connection-mount]'), {
    ...shared,
    onReadError() {
      if (!active()) return;
      nativeVerified = false;
      nativeError = 'unverified';
      tasks.setCalendarStatus(null, true);
      paint();
    },
    onStatusChanged(value) {
      if (!active()) return;
      nativeVerified = Boolean(value);
      if (value) nativeError = '';
      if (value && native && (value.settings.calendarId !== native.settings.calendarId ||
          value.connection?.email !== native.connection?.email)) {
        feed = null;
        sequence++;
        pulling = false;
      }
      if (value) native = value;
      tasks.setCalendarStatus(value, Boolean(nativeError));
      if (value?.canManage && !notifications) {
        notifications = renderDueTaskNotifications(tasks.notificationMount, {
          ...shared,
          getDueState: tasks.getDueState,
        });
      } else if (value && !value.canManage) {
        notifications?.destroy();
        notifications = null;
      }
      paint();
    },
  });
  paint();
  return controller;
}
