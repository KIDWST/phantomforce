import { createProjectOwnerTransport,projectOwnerOpaque as opaque,projectOwnerDigest as digest,projectOwnerText as text,projectOwnerInteger as integer,projectOwnerStamp as stamp,projectOwnerEscape as esc,projectOwnerFreeze as freeze,projectOwnerNonce as nonce,projectOwnerContract as invalid } from './project-owner-client.js?v=phantom-live-20261221-427';
const mounted=new WeakMap(),BASE='/api/business-workspaces/project-calendar',CALLBACK='https://app.phantomforce.online/app/google-mailbox-callback.html';
const validGoogleClientId = value => text(value, 300) && /^[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/u.test(value);
const validGoogleClientSecret = value => text(value, 4096) && /^[\x21-\x7e]{8,4096}$/u.test(value);
const timezone=value=>{try{return text(value,100)&&Boolean(new Intl.DateTimeFormat('en-US',{timeZone:value}));}catch{return false;}};
const offsetLabel=minutes=>(minutes<0?'-':'+')+String(Math.floor(Math.abs(minutes)/60)).padStart(2,'0')+':'+String(Math.abs(minutes)%60).padStart(2,'0');
function googleLink(value){try{const u=new URL(value);return u.protocol==='https:'&&!u.username&&!u.password&&['calendar.google.com','www.google.com'].includes(u.hostname)&&/^\/calendar(?:\/u\/\d+)?\/event/u.test(u.pathname)?u.href:null;}catch{return null;}}
function calendarReservation(raw){
  if(!raw||!opaque(raw.id)||!opaque(raw.requestId)||!opaque(raw.submissionId)||!digest(raw.sourceDigest)||!digest(raw.formDigest)||!stamp(raw.start)||!stamp(raw.end)||Date.parse(raw.end)<=Date.parse(raw.start)||Date.parse(raw.end)-Date.parse(raw.start)>14*86400000||!timezone(raw.timezone)||!integer(raw.bufferMinutes,1440)||!['pending','confirmed','attention'].includes(raw.status)||!stamp(raw.createdAt)||!stamp(raw.updatedAt)||Date.parse(raw.updatedAt)<Date.parse(raw.createdAt)||!['available','requires_original_calendar'].includes(raw.reconciliation))throw invalid();
  const confirmed=raw.status==='confirmed',link=raw.htmlLink===null?null:googleLink(raw.htmlLink);
  if(confirmed?(!stamp(raw.verifiedAt)||!text(raw.providerEventId,1024)||!raw.providerEventId):raw.verifiedAt!==null||raw.providerEventId!==null||raw.htmlLink!==null)throw invalid();
  if(raw.htmlLink!==null&&!link)throw invalid();
  return{id:raw.id,requestId:raw.requestId,submissionId:raw.submissionId,sourceDigest:raw.sourceDigest,formDigest:raw.formDigest,start:raw.start,end:raw.end,timezone:raw.timezone,bufferMinutes:raw.bufferMinutes,status:raw.status,createdAt:raw.createdAt,updatedAt:raw.updatedAt,verifiedAt:raw.verifiedAt,providerEventId:raw.providerEventId,htmlLink:link,reconciliation:raw.reconciliation};
}
export function projectCalendarView(raw){
  if(!raw||raw.ok!==true||raw.tenant_id!=='client-chicagoshots'||typeof raw.canManage!=='boolean'||!integer(raw.version)||!['configuration_required','disconnected','authorizing','attention','connected','ready'].includes(raw.state)||!raw.setup||typeof raw.setup.configured!=='boolean'||![null,'calendar_client_unconfigured','calendar_client_invalid'].includes(raw.setup.reason)||!['tenant','environment','none'].includes(raw.setup.configurationSource)||raw.setup.redirectUri!==CALLBACK||!raw.settings||!text(raw.settings.calendarId,1024))throw invalid();
  let connection=null,pending=null;
  if(raw.connection!==null){if(!text(raw.connection?.email,240)||!raw.connection.email||!/^[^\s@]+@[^\s@]+$/u.test(raw.connection.email))throw invalid();connection={email:raw.connection.email};}
  if(raw.pending!==null){const p=raw.pending;if(!p||!opaque(p.attemptId)||!['pending','exchanging'].includes(p.phase)||!integer(p.expiresAt)||p.expiresAt<1||p.includeTasks!==undefined&&p.includeTasks!==true)throw invalid();pending={attemptId:p.attemptId,phase:p.phase,expiresAt:p.expiresAt,...(p.includeTasks?{includeTasks:true}:{})};}
  if(!Array.isArray(raw.calendars)||raw.calendars.length>100)throw invalid();
  const calendars=raw.calendars.map(c=>{if(!c||!text(c.id,1024)||!c.id||!text(c.name,300)||!c.name||!timezone(c.timezone)||c.accessRole!=='owner')throw invalid();return{id:c.id,name:c.name,timezone:c.timezone,accessRole:'owner'};});
  if(new Set(calendars.map(c=>c.id)).size!==calendars.length||!Array.isArray(raw.reservations)||raw.reservations.length>100)throw invalid();
  const reservations=raw.reservations.map(calendarReservation),c=raw.counts;
  if(new Set(reservations.map(r=>r.id)).size!==reservations.length||new Set(reservations.map(r=>r.requestId)).size!==reservations.length||!c||!integer(c.totalReservations,1000)||!integer(c.returnedReservations,100)||c.returnedReservations!==reservations.length||!integer(c.offset,1000)||c.offset+c.returnedReservations>c.totalReservations||(c.nextOffset!==null&&(!integer(c.nextOffset,1000)||c.nextOffset!==c.offset+c.returnedReservations||c.nextOffset>=c.totalReservations||!c.returnedReservations))||(c.nextOffset===null&&c.offset+c.returnedReservations!==c.totalReservations))throw invalid();
  if(raw.state==='ready'&&(!connection||!raw.settings.calendarId||!calendars.some(c=>c.id===raw.settings.calendarId)))throw invalid();
  const reservation=raw.reservation===undefined?null:calendarReservation(raw.reservation);
  return freeze({canManage:raw.canManage,version:raw.version,state:raw.state,setup:{configured:raw.setup.configured,reason:raw.setup.reason,configurationSource:raw.setup.configurationSource,redirectUri:CALLBACK},connection,pending,calendars,settings:{calendarId:raw.settings.calendarId},reservations,counts:{totalReservations:c.totalReservations,returnedReservations:c.returnedReservations,offset:c.offset,nextOffset:c.nextOffset},reservation,replayed:raw.replayed===true});
}
function authorizationView(raw){
  let u;try{u=new URL(raw.authorizationUrl);}catch{throw invalid();}
  if(raw.canManage!==true||!integer(raw.version)||!opaque(raw.attemptId)||!opaque(raw.state)||!integer(raw.expiresAt)||raw.expiresAt<1||u.origin!=='https://accounts.google.com'||u.pathname!=='/o/oauth2/v2/auth'||u.username||u.password||u.hash||u.searchParams.getAll('state').length!==1||u.searchParams.get('state')!==raw.state||u.searchParams.getAll('redirect_uri').length!==1||u.searchParams.get('redirect_uri')!==CALLBACK)throw invalid();
  return freeze({version:raw.version,attemptId:raw.attemptId,state:raw.state,authorizationUrl:u.href,expiresAt:raw.expiresAt,callbackOrigin:new URL(CALLBACK).origin});
}
function intervalBody(fields){if(!fields||!integer(fields.expectedVersion)||!opaque(fields.requestId)||!stamp(fields.start)||!stamp(fields.end)||!timezone(fields.timezone)||!integer(fields.bufferMinutes,1440)||Date.parse(fields.end)<=Date.parse(fields.start)||Date.parse(fields.end)-Date.parse(fields.start)>14*86400000)throw invalid();return{expectedVersion:fields.expectedVersion,requestId:fields.requestId,start:fields.start,end:fields.end,timezone:fields.timezone,bufferMinutes:fields.bufferMinutes};}
const dueDay = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/u.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const eventId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,1024}$/u.test(value);
const eventTag = value => typeof value === 'string' && value.length <= 256 && /^"[\x21\x23-\x7e]+"$/u.test(value);
const eventRequestId = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(value);
const orderedEventDates = (start, end, allDay) => (allDay ? dueDay(start) && dueDay(end) : stamp(start) && stamp(end)) &&
  Date.parse(end) > Date.parse(start);

function googleEvent(row) {
  if (!row || !text(row.id, 1024) || !row.id || !text(row.title, 1000) || typeof row.allDay !== 'boolean' ||
      !orderedEventDates(row.start, row.end, row.allDay) || (row.location !== undefined && !text(row.location, 1000)) ||
      (row.htmlLink != null && !googleLink(row.htmlLink)) || (row.etag !== undefined && (!eventTag(row.etag) || !eventId(row.id)))) {
    throw invalid();
  }
  return { id: row.id, title: row.title, start: row.start, end: row.end, allDay: row.allDay,
    ...(row.location ? { location: row.location } : {}), ...(row.htmlLink ? { htmlLink: googleLink(row.htmlLink) } : {}),
    ...(row.etag ? { etag: row.etag } : {}) };
}

export function projectCalendarEventView(raw, from, to) {
  const value = projectCalendarView(raw), feed = raw.eventFeed;
  const calendar = value.calendars.find(row => row.id === value.settings.calendarId);
  if (!feed || !calendar || feed.calendarId !== calendar.id || feed.calendarName !== calendar.name ||
      feed.timezone !== calendar.timezone || feed.from !== new Date(from).toISOString() ||
      feed.to !== new Date(to).toISOString() || !stamp(feed.observedAt) || typeof feed.truncated !== 'boolean' ||
      feed.limit !== 500 || !Array.isArray(feed.events) || feed.events.length > 500) throw invalid();
  const events = feed.events.map(googleEvent);
  if (new Set(events.map(row => row.id)).size !== events.length) throw invalid();
  return freeze({ ...value, eventFeed: { calendarId: feed.calendarId, calendarName: feed.calendarName,
    timezone: feed.timezone, from: feed.from, to: feed.to, observedAt: feed.observedAt, events,
    truncated: feed.truncated, limit: 500 } });
}

function eventBody(input) {
  const eventLine = (value, max) => text(value, max) && !/[\u0000-\u001f\u007f]/u.test(value);
  if (!input || !eventLine(input.title, 300) || !input.title.trim() || !eventLine(input.location ?? '', 500) ||
      typeof input.allDay !== 'boolean' || !orderedEventDates(input.start, input.end, input.allDay) ||
      (!input.allDay && (input.start.length > 40 || input.end.length > 40))) throw invalid();
  return { title: input.title.trim(), location: (input.location ?? '').trim(),
    start: input.start, end: input.end, allDay: input.allDay };
}

function writtenEventView(raw, expected, id) {
  const value = projectCalendarView(raw), event = googleEvent(raw.event);
  if (!value.canManage || value.state !== 'ready' || !eventId(event.id) || (id && event.id !== id) ||
      event.allDay !== expected.allDay || event.title !== expected.title || (event.location ?? '') !== expected.location ||
      Date.parse(event.start) !== Date.parse(expected.start) || Date.parse(event.end) !== Date.parse(expected.end)) throw invalid();
  return freeze({ ...value, event });
}

export function projectCalendarDueTasksView(raw) {
  const states = ['connection_required', 'tasks_permission_required', 'ready'];
  if (!raw || raw.ok !== true || raw.tenant_id !== 'client-chicagoshots' || raw.canManage !== true ||
      !states.includes(raw.state) || !dueDay(raw.today) || !dueDay(raw.through) ||
      Date.parse(raw.through) - Date.parse(raw.today) !== 5 * 86400000 || typeof raw.truncated !== 'boolean' ||
      !Array.isArray(raw.tasks) || raw.tasks.length > 500 ||
      (raw.state === 'ready' ? !stamp(raw.observedAt) : raw.observedAt !== null || raw.tasks.length > 0 || raw.truncated)) {
    throw invalid();
  }
  const tasks = raw.tasks.map(task => {
    if (!task || !text(task.id, 2048) || !task.id || !text(task.title, 1000) || !task.title.trim() ||
        !dueDay(task.dueDate) || !integer(task.daysLeft, 5) ||
        Date.parse(task.dueDate) - Date.parse(raw.today) !== task.daysLeft * 86400000 ||
        (task.shortForm !== null && !integer(task.shortForm)) ||
        (task.longForm !== null && !integer(task.longForm))) throw invalid();
    return { id: task.id, title: task.title, dueDate: task.dueDate, daysLeft: task.daysLeft,
      shortForm: task.shortForm, longForm: task.longForm };
  });
  if (new Set(tasks.map(task => task.id)).size !== tasks.length) throw invalid();
  tasks.sort((a, b) => a.daysLeft - b.daysLeft || a.title.localeCompare(b.title));
  return freeze({ state: raw.state, today: raw.today, through: raw.through,
    observedAt: raw.observedAt, tasks, truncated: raw.truncated });
}

export function createProjectCalendarClient(options){
  const t=createProjectOwnerTransport(BASE,options),version=v=>{if(!integer(v))throw invalid();return v;},id=v=>{if(!opaque(v))throw invalid();return v;},status=async(path='',body)=>projectCalendarView(await t.request(path,body));
  const events=async(from,to,v)=>{if(!stamp(from)||!stamp(to)||Date.parse(to)<=Date.parse(from)||Date.parse(to)-Date.parse(from)>42*86400000)throw invalid();return projectCalendarEventView(await t.request('/events',{expectedVersion:version(v),from,to}),from,to);};
  const dueTasks = async (refresh = false) => projectCalendarDueTasksView(await t.request(refresh ? '/due-tasks?refresh=1' : '/due-tasks'));
  const createEvent = async fields => {
    if (!eventRequestId(fields?.requestId)) throw invalid();
    const event = eventBody(fields.event);
    return writtenEventView(await t.request('/events/create', {
      expectedVersion: version(fields.expectedVersion), requestId: fields.requestId, event,
    }), event);
  };
  const updateEvent = async fields => {
    if (!eventId(fields?.eventId) || !eventTag(fields.etag)) throw invalid();
    const event = eventBody(fields.event);
    return writtenEventView(await t.request('/events/update', {
      expectedVersion: version(fields.expectedVersion), eventId: fields.eventId, etag: fields.etag, event,
    }), event, fields.eventId);
  };
  return{events,dueTasks,createEvent,updateEvent,active:t.active,destroy:t.destroy,load:(offset=0)=>{if(!integer(offset,1000))throw invalid();return status(offset?'?offset='+offset:'');},application:(clientId,clientSecret,v)=>{if(!validGoogleClientId(clientId)||!validGoogleClientSecret(clientSecret))throw invalid();return status('/application',{expectedVersion:version(v),application:{clientId,clientSecret}});},start:async(v,includeTasks=false,replaceAttemptId)=>authorizationView(await t.request('/start',{expectedVersion:version(v),...(includeTasks===true?{includeTasks:true}:{}),...(replaceAttemptId===undefined?{}:{replaceAttemptId:id(replaceAttemptId)})})),complete:fields=>{if(!opaque(fields?.attemptId)||!opaque(fields.state)||!text(fields.code,8192)||!fields.code)throw invalid();return status('/complete',{attemptId:fields.attemptId,state:fields.state,code:fields.code});},calendars:v=>status('/calendars',{expectedVersion:version(v)}),select:(calendarId,v)=>{if(!text(calendarId,1024)||!calendarId)throw invalid();return status('/settings',{expectedVersion:version(v),calendarId});},disconnect:v=>status('/disconnect',{expectedVersion:version(v)}),reserve:async(submissionId,fields)=>{const result=await status('/submissions/'+id(submissionId)+'/reserve',intervalBody(fields));if(!result.reservation||result.reservation.submissionId!==submissionId||result.reservation.requestId!==fields.requestId)throw invalid();return result;},reconcile:async(submissionId,reservationId,v)=>{const result=await status('/submissions/'+id(submissionId)+'/reconcile',{expectedVersion:version(v),reservationId:id(reservationId)});if(!result.reservation||result.reservation.submissionId!==submissionId||result.reservation.id!==reservationId)throw invalid();return result;}};
}
function localParts(instant,zone){const values=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date(instant)).map(p=>[p.type,p.value]));return`${values.year}-${values.month}-${values.day}T${values.hour}:${values.minute}`;}
/** Resolves real local times without guessing through daylight-saving gaps or overlaps. */
export function projectCalendarTimeChoices(local,zone){
  if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/u.test(local)||!timezone(zone))return[];const guess=Date.parse(local+'Z');if(!Number.isFinite(guess)||new Date(guess).toISOString().slice(0,16)!==local)return[];
  const offsets=new Set();for(const delta of[-48,-24,-12,0,12,24,48]){const instant=guess+delta*3600000,parts=localParts(instant,zone),offset=(Date.parse(parts+'Z')-instant)/60000;if(Number.isInteger(offset))offsets.add(offset);}
  return[...offsets].map(offset=>({offset:offsetLabel(offset),iso:local+':00'+offsetLabel(offset),instant:guess-offset*60000})).filter(row=>localParts(row.instant,zone)===local).sort((a,b)=>a.instant-b.instant);
}
export function projectCalendarInterval(draft,expectedVersion,requestId,now=Date.now()){
  const choose=(local,offset)=>{const choices=projectCalendarTimeChoices(local,draft.timezone);if(!choices.length)throw new Error('Choose a real local date and time in the selected timezone. Daylight-saving gaps cannot be reserved.');if(choices.length>1&&!offset)throw new Error('This time occurs twice when daylight saving ends. Choose its UTC offset.');const chosen=choices.find(c=>choices.length===1||c.offset===offset);if(!chosen)throw new Error('Choose the UTC offset for the selected local time.');return chosen;};
  const a=choose(draft.start,draft.startOffset),b=choose(draft.end,draft.endOffset);if(a.instant<=now||a.instant>now+730*86400000)throw new Error('Choose a future project start within the next two years.');if(b.instant<=a.instant||b.instant-a.instant>14*86400000)throw new Error('Choose a complete positive project interval of at most 14 days.');if(!/^\d{1,4}$/u.test(String(draft.bufferMinutes)))throw new Error('Choose a whole number of buffer minutes from 0 to 1440.');return intervalBody({expectedVersion,requestId,start:a.iso,end:b.iso,timezone:draft.timezone,bufferMinutes:Number(draft.bufferMinutes)});
}
function when(row){return new Intl.DateTimeFormat(undefined,{timeZone:row.timezone,dateStyle:'medium',timeStyle:'short'}).format(new Date(row.start))+' – '+new Intl.DateTimeFormat(undefined,{timeZone:row.timezone,dateStyle:'medium',timeStyle:'short'}).format(new Date(row.end))+' · '+row.timezone;}
/** GET-only saved reservation evidence; never connects, reserves or reconciles. */
export function renderProjectCalendarEvidence(root,options){
  if(!opaque(options.submissionId))throw invalid();
  const expected=options.expectedSource?structuredClone(options.expectedSource):null;
  if(expected&&(!digest(expected.formDigest)||!digest(expected.sourceDigest)))throw invalid();
  mounted.get(root)?.destroy();let disposed=false,client,value=null,busy=false,failure='';
  const active=()=>!disposed&&mounted.get(root)===controller&&(options.isActive?.()??true);
  const controller={active:()=>active()&&client.active(),refresh:()=>load(false),destroy(){if(disposed)return;disposed=true;client?.destroy();value=null;if(mounted.get(root)===controller){mounted.delete(root);root.replaceChildren();}}};mounted.set(root,controller);
  root.innerHTML='<section class="business-panel project-calendar" data-project-calendar-evidence><header class="business-panel-heading"><h3>Saved calendar evidence</h3><button type="button" class="business-button" data-pc-evidence-refresh>Refresh saved receipts</button></header><p data-pc-evidence-status role="status"></p><p class="business-alert" data-pc-evidence-error role="alert" hidden></p><p class="business-muted">This reads saved reservation evidence. It does not check Google again or reserve calendar time.</p><div data-pc-evidence-rows></div><button type="button" class="business-button" data-pc-evidence-more hidden>Check older saved receipts</button></section>';
  const panel=root.querySelector('[data-project-calendar-evidence]'),status=root.querySelector('[data-pc-evidence-status]'),error=root.querySelector('[data-pc-evidence-error]'),rows=root.querySelector('[data-pc-evidence-rows]'),refresh=root.querySelector('[data-pc-evidence-refresh]'),more=root.querySelector('[data-pc-evidence-more]');
  const linked=()=>value?.reservations.filter(row=>row.submissionId===options.submissionId)||[];
  function paint(){if(!active()||!client.active()){controller.destroy();return;}panel.setAttribute('aria-busy',String(busy));refresh.disabled=busy;more.disabled=busy;error.hidden=!failure;error.textContent=failure;more.hidden=!value||value.counts.nextOffset===null;
    status.textContent=value?`${value.reservations.length} of ${value.counts.totalReservations} workspace reservation receipts checked; ${linked().length} linked to this request. ${expected?(linked().length?'Original request fingerprint matched.':'No linked receipt available for fingerprint comparison.'):'Original request fingerprint not compared in this view.'}${failure?' Refresh failed; previously loaded evidence is shown.':''}`:busy?'Loading saved reservation evidence…':failure?'Saved calendar evidence is unavailable.':'No calendar evidence loaded.';
    rows.innerHTML=!value?'':linked().length?linked().map(row=>`<article data-pc-evidence-reservation="${row.id}"><p class="business-eyebrow">${row.status==='confirmed'?'Saved verified reservation receipt':row.status==='pending'?'Saved attempt · verification pending':'Saved attempt · attention required'}</p><p><strong>${esc(when(row))}</strong></p><p>${row.bufferMinutes?row.bufferMinutes+' minutes of buffer before and after the project.':'No additional buffer recorded.'}</p>${row.status==='confirmed'?`<p>Last verified ${esc(new Date(row.verifiedAt).toLocaleString())}.</p>${row.reconciliation==='requires_original_calendar'?'<p class="business-muted">The original calendar is required to check this historical receipt again.</p>':''}<details><summary>Saved provider receipt</summary><p class="pc-copy">${esc(row.providerEventId)}</p>${row.htmlLink?`<a href="${esc(row.htmlLink)}" target="_blank" rel="noopener noreferrer">Open saved Google event</a>`:''}</details>`:'<p class="business-muted">This saved attempt does not establish a confirmed booking.</p>'}</article>`).join(''):`<p class="business-muted">${value.counts.nextOffset===null?'No saved reservation receipt is recorded for this request.':'No linked receipt appears in the loaded pages. Check older saved receipts before concluding none exists.'}</p>`;
  }
  async function load(append){if(!active()||busy)return;const offset=append?value?.counts.nextOffset:0;if(offset===null||offset===undefined)return;busy=true;failure='';paint();try{const next=await client.load(offset);if(!active())return;if(next.counts.offset!==offset||expected&&next.reservations.some(row=>row.submissionId===options.submissionId&&(row.formDigest!==expected.formDigest||row.sourceDigest!==expected.sourceDigest)))throw invalid();
      if(append){if(!value||next.version!==value.version||next.counts.totalReservations!==value.counts.totalReservations||next.reservations.some(row=>value.reservations.some(old=>old.id===row.id)))throw invalid();value={...next,reservations:[...value.reservations,...next.reservations]};}else value=next;
    }catch(e){if(active())failure=e.message;}finally{if(active()){busy=false;paint();}}}
  client=createProjectCalendarClient({...options,isActive:active,onInvalidate:reason=>{if(disposed||mounted.get(root)!==controller)return;const notify=active();controller.destroy();if(notify){if(reason?.kind==='authority')options.onDenied?.(reason);else options.onInvalidate?.(reason);}}});refresh.addEventListener('click',()=>void load(false));more.addEventListener('click',()=>void load(true));void load(false);return controller;
}
export function renderProjectCalendarConnection(root,options){const {submissionId:_source,...connection}=options;return renderProjectCalendar(root,{...connection,connectionOnly:true});}
export function renderProjectCalendar(root,options){
  mounted.get(root)?.destroy();if(options.submissionId!==undefined&&!opaque(options.submissionId))throw invalid();
  const win=options.window??globalThis.window;let disposed=false,client,value=null,busy=false,failure='',notice='',needsRead=false,popup=null,authorization=null,completion=null,pendingWrite=null,intervalOpen=false,offsets=[0];
  let draft={start:'',end:'',timezone:'America/Chicago',startOffset:'',endOffset:'',bufferMinutes:'0'};
  let applicationId = '', applicationError = '', savingApplication = false;
  const active=()=>!disposed&&mounted.get(root)===controller&&(options.isActive?.()??true);
  const canAuthorize = () => active() && client.active() && !busy && !needsRead && value?.canManage && value.setup.configured;
  const canConnectTasks = () => canAuthorize() && !value.pending;
  const interruptedSignIn = () => value?.state === 'attention' ? value.pending : null;
  const controller={active:()=>active()&&client.active(),refresh,canConnectTasks,connectTasks:()=>connect(true),destroy(){if(disposed)return;disposed=true;client?.destroy();win?.removeEventListener('message',receive);try{popup?.close();}catch{}popup=null;authorization=null;completion=null;pendingWrite=null;value=null;draft=null;applicationId='';applicationError='';if(mounted.get(root)===controller){mounted.delete(root);root.replaceChildren();}}};mounted.set(root,controller);
  root.innerHTML='<section class="business-panel project-calendar" data-project-calendar><header class="business-panel-heading"><div><p class="business-eyebrow">Whole-project availability</p><h3>Project calendar</h3></div><button type="button" class="business-button" data-pc-refresh>Refresh</button></header><p data-pc-status role="status"></p><p class="business-alert" data-pc-error role="alert" hidden></p><p data-pc-notice role="status"></p><div data-pc-receipts></div><div data-pc-interval></div><details data-pc-settings><summary>Google Calendar connection</summary><div data-pc-connection></div></details></section>';
  if(options.connectionOnly){root.querySelector('h3').textContent='Google Calendar connection';root.querySelector('.business-eyebrow').textContent='Native workspace connection';root.querySelector('[data-pc-settings]').open=true;}
  const panel=root.querySelector('[data-project-calendar]'),status=root.querySelector('[data-pc-status]'),error=root.querySelector('[data-pc-error]'),notify=root.querySelector('[data-pc-notice]'),receipts=root.querySelector('[data-pc-receipts]'),interval=root.querySelector('[data-pc-interval]'),connection=root.querySelector('[data-pc-connection]'),refreshButton=root.querySelector('[data-pc-refresh]');
  const currentRows=()=>options.submissionId?value.reservations.filter(r=>r.submissionId===options.submissionId):value.reservations;
  const report=()=>{if(active()&&client.active())options.onStatusChanged?.(needsRead?null:value);};
  const reportReservation=row=>{if(active()&&client.active()&&row)options.onReservationChanged?.({submissionId:row.submissionId,reservationId:row.id,status:row.status,start:row.start,end:row.end,verifiedAt:row.verifiedAt});};
  function observePending(){if(!pendingWrite||!value)return;const row=value.reservations.find(r=>r.requestId===pendingWrite.fields.requestId);if(row){pendingWrite.reservationId=row.id;if(row.status==='confirmed')pendingWrite=null;}if(pendingWrite)pendingWrite.checked=true;}
  function paint(){
    if(!active()||!client.active()){controller.destroy();return;}panel.setAttribute('aria-busy',String(busy));refreshButton.disabled=busy;error.hidden=!failure;error.textContent=failure;notify.textContent=notice;
    if(!value){status.textContent=busy?'Checking saved calendar access and reservation receipts…':'Calendar status is unavailable.';receipts.replaceChildren();interval.replaceChildren();connection.replaceChildren();return;}
    status.textContent=savingApplication?'Saving Google application…':needsRead?'Calendar status needs checking. Refresh before making another change.':({configuration_required:'Google Calendar application setup is required.',disconnected:value.setup.configurationSource==='tenant'?'Google application saved. Connect your Google account to continue.':'Google Calendar is not connected.',authorizing:'Google sign-in is pending.',attention:interruptedSignIn()?'Google sign-in was interrupted. Restart sign-in to continue.':'Calendar access or a saved reservation needs attention.',connected:'Google connected. Select an owned calendar.',ready:'Owned calendar selected. Each project still requires a verified reservation.'})[value.state];
    const rows=currentRows(),unresolved=rows.some(r=>r.status!=='confirmed'),canReserve=value.canManage&&value.state==='ready'&&!needsRead&&!value.pending&&!unresolved;
    receipts.innerHTML=(rows.length?rows.map(row=>`<article data-pc-reservation="${row.id}"><p class="business-eyebrow">${row.status==='confirmed'?'Saved verified Google reservation':row.status==='pending'?'Reservation pending verification':'Reservation needs attention'}</p><p><strong>${esc(when(row))}</strong></p><p>${row.bufferMinutes?esc(row.bufferMinutes)+' minutes protected before and after the project.':'No additional buffer.'}</p>${row.status==='confirmed'?`<p>Google event receipt verified ${esc(new Date(row.verifiedAt).toLocaleString())}.</p><details><summary>Provider receipt</summary><p class="pc-copy">${esc(row.providerEventId)}</p>${row.htmlLink?`<a href="${esc(row.htmlLink)}" target="_blank" rel="noopener noreferrer">Open verified Google event</a>`:''}</details>`:`<p>A booking is not confirmed. ${row.reconciliation==='requires_original_calendar'?'Reconnect the original Google account and calendar to check this attempt.':'Check the original reservation before creating another.'}</p>${value.canManage?`<button type="button" class="business-button" data-pc-reconcile="${row.id}" ${busy||needsRead?'disabled':''}>Check original reservation</button>`:''}`}</article>`).join(''):'<p class="business-muted">No verified reservation is shown for '+(options.submissionId?'this project on the loaded page':'the loaded calendar page')+'. A requested date does not reserve calendar time.</p>')+`<p class="business-muted">${value.counts.returnedReservations} of ${value.counts.totalReservations} saved reservations loaded${value.counts.offset?' · page starts at '+(value.counts.offset+1):''}.</p><div class="pb-actions">${value.counts.offset?'<button type="button" class="business-button" data-pc-newer>Newer reservations</button>':''}${value.counts.nextOffset!==null?'<button type="button" class="business-button" data-pc-older>Older reservations</button>':''}</div>`;
    for(const row of rows.filter(row=>row.status==='confirmed')){const article=receipts.querySelector(`[data-pc-reservation="${row.id}"]`);if(article&&value.canManage){const button=root.ownerDocument.createElement('button');button.type='button';button.className='business-button';button.dataset.pcReconcile=row.id;button.disabled=busy||needsRead;button.textContent='Check calendar receipt';article.append(button);}}
    receipts.querySelectorAll('[data-pc-reconcile]').forEach(button=>button.addEventListener('click',()=>void reconcile(button.dataset.pcReconcile)));
    if(!options.submissionId)receipts.replaceChildren();
    receipts.querySelector('[data-pc-older]')?.addEventListener('click',()=>void refresh(value.counts.nextOffset));receipts.querySelector('[data-pc-newer]')?.addEventListener('click',()=>void refresh(offsets[Math.max(0,offsets.indexOf(value.counts.offset)-1)]||0));
    const offsetControl=side=>{const choices=projectCalendarTimeChoices(draft[side],draft.timezone);return choices.length>1?`<label>UTC offset for ${side}<select name="${side}Offset" required><option value="">Choose repeated time…</option>${choices.map(c=>`<option value="${c.offset}"${draft[side+'Offset']===c.offset?' selected':''}>${c.offset}</option>`).join('')}</select></label>`:'';};
    interval.innerHTML=!options.submissionId?'':pendingWrite?`<p class="business-alert">The original reservation request is retained. ${pendingWrite.checked?'Check the saved receipt or explicitly retry the exact original request.':'Refresh to check its outcome before retrying.'}</p>${pendingWrite.reservationId?'':`<button type="button" class="business-button" data-pc-retry ${busy||!pendingWrite.checked||needsRead?'disabled':''}>Retry original reservation request</button>`}`:value.canManage?`<form data-pc-form><h4>Reserve the complete project interval</h4><p class="business-muted">Include the full period you need on location. Reservation checks existing busy events and protected project intervals, then verifies the Google event receipt.</p><fieldset ${busy||!canReserve?'disabled':''}><div class="pb-grid"><label>Project starts<input type="datetime-local" name="start" value="${esc(draft.start)}" required></label><label>Project ends<input type="datetime-local" name="end" value="${esc(draft.end)}" required></label><label>Timezone<input name="timezone" value="${esc(draft.timezone)}" maxlength="100" required></label><label>Buffer before and after (minutes)<input type="number" name="bufferMinutes" value="${esc(draft.bufferMinutes)}" min="0" max="1440" step="1" required></label>${offsetControl('start')}${offsetControl('end')}</div><label class="pc-check"><input type="checkbox" name="confirm" required> I reviewed the full project interval and its timezone.</label><button type="submit" class="business-button business-button-primary">Reserve project interval</button></fieldset>${!canReserve?'<p class="business-muted">'+(unresolved?'Check the unresolved reservation for this project first.':'Connect and select an owned Google Calendar, then refresh to reserve.')+'</p>':''}</form>`:'<p class="business-muted">Workspace manager access is required to reserve project time.</p>';
    const form=interval.querySelector('[data-pc-form]');
    if(form&&(!canReserve||rows.some(row=>row.status==='confirmed'))){const disclosure=root.ownerDocument.createElement('details'),summary=root.ownerDocument.createElement('summary');summary.textContent=canReserve?'Reserve another project interval':'Project reservation requirements';disclosure.dataset.pcIntervalDisclosure='';disclosure.open=intervalOpen;disclosure.append(summary,form);interval.replaceChildren(disclosure);disclosure.addEventListener('toggle',()=>{intervalOpen=disclosure.open;});}
    form?.addEventListener('input',event=>{const data=new FormData(form);draft={...draft,...Object.fromEntries(['start','end','timezone','bufferMinutes','startOffset','endOffset'].map(k=>[k,String(data.get(k)||'')]))};if(['start','end','timezone'].includes(event.target.name)){const focused=event.target.name,selection=[event.target.selectionStart,event.target.selectionEnd];paint();const input=interval.querySelector(`[name="${focused}"]`);input?.focus();try{input?.setSelectionRange(...selection);}catch{}}});form?.addEventListener('submit',event=>{event.preventDefault();if(form.reportValidity())void reserve();});interval.querySelector('[data-pc-retry]')?.addEventListener('click',()=>void reserve(true));
    const applicationOpen = Boolean(applicationError) ||
      (connection.querySelector('[data-pc-application-settings]')?.open ?? !value.setup.configured);
    const restart = interruptedSignIn();
    const nextTaskStep = options.connectionOnly && value.setup.configured && !value.connection && !restart;
    const locked = busy || needsRead || Boolean(value.pending);
    connection.innerHTML = `${value.connection
      ? `<p>Connected Google account: ${esc(value.connection.email)}</p>`
      : '<p>Connect the account where you keep your calendar or tasks.</p>'}
      ${!value.canManage
        ? '<p class="business-muted">Workspace manager access is required to change this connection.</p>'
        : `<div class="pb-actions">
          ${nextTaskStep ? `<button type="button" class="business-button business-button-primary" data-pc-connect-tasks ${locked?'disabled':''}>Connect Google Tasks</button>` : ''}
          ${value.setup.configured && !value.connection && !restart ? `<button type="button" class="business-button" data-pc-connect ${locked?'disabled':''}>Connect Google Calendar</button>` : ''}
          ${restart ? `<button type="button" class="business-button business-button-primary" data-pc-restart ${busy||needsRead?'disabled':''}>Restart Google sign-in</button>` : ''}
          ${completion && !restart ? `<button type="button" class="business-button" data-pc-complete ${busy||needsRead?'disabled':''}>Retry original sign-in completion</button>` : ''}
          ${value.connection ? `<button type="button" class="business-button" data-pc-calendars ${busy||needsRead?'disabled':''}>Refresh owned calendars</button>
            <button type="button" class="business-button" data-pc-disconnect ${busy||needsRead?'disabled':''}>Disconnect Google</button>` : ''}
        </div>
        ${value.connection ? `<form data-pc-calendar-form>
          <label>Owned calendar<select name="calendarId" required ${busy||needsRead?'disabled':''}>
            <option value="">Choose an owned calendar…</option>
            ${value.calendars.map(c => `<option value="${esc(c.id)}"${c.id===value.settings.calendarId?' selected':''}>${esc(c.name)} · ${esc(c.timezone)}</option>`).join('')}
          </select></label>
          <button type="submit" class="business-button" ${busy||needsRead||!value.calendars.length?'disabled':''}>Use selected calendar</button>
        </form>` : ''}
        <details data-pc-application-settings ${applicationOpen?'open':''}>
      <summary>Google application setup</summary>
      <p>Create a Google Cloud web OAuth client for this workspace. The redirect URI must be:</p>
      <p class="pc-copy">${CALLBACK}</p>
      <p class="business-muted">${value.setup.configured?(value.setup.configurationSource==='tenant'?'Google application saved.':'Google application is configured.'):'No Google application is saved yet.'} Credentials are sent privately to the encrypted server store.</p>
      <form data-pc-application autocomplete="off" method="post">
        <p class="business-alert" data-pc-application-error role="alert" tabindex="-1" ${applicationError?'':'hidden'}>${esc(applicationError)}</p>
        <fieldset ${locked||value.connection?'disabled':''}>
          <label>Google web client ID<input name="clientId" value="${esc(applicationId)}" maxlength="300" autocomplete="off" autocapitalize="off" spellcheck="false" required></label>
          <label>Google client secret<input type="password" name="clientSecret" maxlength="4096" autocomplete="new-password" required></label>
          <button type="submit" class="business-button">${savingApplication?'Saving…':'Save Google application'}</button>
        </fieldset>
      </form>${value.connection||value.pending?'<p>Disconnect or finish the pending sign-in before replacing application credentials.</p>':''}</details>`}`;
    connection.querySelector('[data-pc-connect]')?.addEventListener('click',()=>void connect());connection.querySelector('[data-pc-calendars]')?.addEventListener('click',()=>void mutate(()=>client.calendars(value.version),'Owned calendar list refreshed.'));connection.querySelector('[data-pc-disconnect]')?.addEventListener('click',()=>void mutate(()=>client.disconnect(value.version),'Google disconnected. Saved reservation receipts were preserved.'));connection.querySelector('[data-pc-complete]')?.addEventListener('click',()=>void complete());
    connection.querySelector('[data-pc-connect-tasks]')?.addEventListener('click', () => void connect(true));
    connection.querySelector('[data-pc-restart]')?.addEventListener('click', () =>
      void connect(Boolean(restart.includeTasks), restart.attemptId));
    connection.querySelector('[data-pc-calendar-form]')?.addEventListener('submit',event=>{event.preventDefault();const form=event.currentTarget;if(!form.reportValidity()||!value.canManage||busy||needsRead)return;const selected=String(new FormData(form).get('calendarId')||'');if(value.calendars.some(c=>c.id===selected))void mutate(()=>client.select(selected,value.version),'Owned calendar selected. No reservation was created.',current=>current.state==='ready'&&current.settings.calendarId===selected&&current.calendars.some(c=>c.id===selected));});
    connection.querySelector('[data-pc-application]')?.addEventListener('submit', event => {
      event.preventDefault();
      const form = event.currentTarget;
      if (!form.reportValidity() || !value.canManage || locked || value.connection) return;
      const data = new FormData(form);
      const id = String(data.get('clientId') || '').trim();
      const secret = String(data.get('clientSecret') || '').trim();
      form.reset();
      applicationId = validGoogleClientId(id) ? id : '';
      if (!applicationId || !validGoogleClientSecret(secret)) {
        applicationError = !applicationId
          ? 'Copy the web client ID ending in .apps.googleusercontent.com from Google Cloud and enter the client secret again.'
          : 'Copy the client secret from the same Google Cloud web client and enter it again.';
        paint();
        connection.querySelector('[data-pc-application-error]')?.focus();
        return;
      }
      void saveApplication(id, secret);
    });
  }
  async function saveApplication(id, secret) {
    if (!active() || busy || !value?.canManage || needsRead || value.connection || value.pending) return;
    busy = savingApplication = true;
    applicationError = failure = notice = '';
    report();
    paint();
    let saved = false;
    try {
      const next = await client.application(id, secret, value.version);
      if (!active()) return;
      if (!next.setup.configured || next.setup.configurationSource !== 'tenant') throw invalid();
      value = next;
      applicationId = '';
      connection.querySelector('[data-pc-application-settings]')?.removeAttribute('open');
      notice = options.connectionOnly ? 'Google application saved. Choose Connect Google Tasks to approve access.' :
        'Google application saved. Connect your Google account to continue.';
      saved = true;
    } catch (e) {
      if (active()) {
        needsRead = e.status !== 400;
        applicationError = needsRead
          ? 'PhantomForce could not confirm the save. Click Refresh in this panel and check the saved status before trying again.'
          : 'PhantomForce rejected the credentials. Check the web client ID and secret in Google Cloud, then try again.';
      }
    } finally {
      if (active()) {
        busy = savingApplication = false;
        report();
        paint();
        const step = saved ? '[data-pc-connect-tasks], [data-pc-connect]' : '[data-pc-application-error]';
        connection.querySelector(step)?.focus();
      }
    }
  }
  async function refresh(offset=0){if(!active()||busy)return;busy=true;failure='';needsRead=true;report();paint();try{const next=await client.load(offset);if(!active())return;value=next;needsRead=false;if(!offsets.includes(next.counts.offset))offsets.push(next.counts.offset);observePending();if(!next.canManage){authorization=null;completion=null;pendingWrite=null;try{popup?.close();}catch{}popup=null;}}catch(e){if(active()){failure=e.message;needsRead=true;options.onReadError?.(e);}}finally{if(active()){busy=false;report();paint();}}}
  async function mutate(work,message,confirmed){
    if(!active()||busy||!value?.canManage||needsRead)return;
    busy=true;failure='';notice='';needsRead=true;report();paint();
    try{
      const next=await work();
      if(!active())return;
      value=next;needsRead=false;observePending();notice=message;
    }catch(e){
      if(active()){
        failure=e.message;needsRead=true;
        if(confirmed){
          try{
            const current=await client.load();
            if(!active())return;
            value=current;needsRead=false;observePending();
            if(confirmed(current)){failure='';notice=message;}
            else failure='The latest saved calendar choice did not match. Review the current selection before retrying.';
          }catch{if(active()){failure=e.message;needsRead=true;}}
        }
      }
    }finally{if(active()){busy=false;report();paint();}}
  }
  async function reserve(retry=false){
    if(!active()||busy||!value?.canManage||needsRead||!options.submissionId)return;
    if(retry?(!pendingWrite||!pendingWrite.checked||pendingWrite.reservationId):value.state!=='ready'||value.pending||currentRows().some(r=>r.status!=='confirmed'))return;
    if(!retry){try{pendingWrite={fields:projectCalendarInterval(draft,value.version,nonce(),options.now?.()??Date.now()),checked:false,reservationId:null};}catch(e){failure=e.message;paint();return;}}
    busy=true;failure='';notice='';needsRead=true;report();paint();try{const result=await client.reserve(options.submissionId,pendingWrite.fields);if(!active())return;value=result;needsRead=false;const requestId=pendingWrite.fields.requestId;observePending();const row=result.reservation;if(row&&row.submissionId===options.submissionId&&row.requestId===requestId){if(row.status==='confirmed')pendingWrite=null;else if(pendingWrite)pendingWrite.reservationId=row.id;}notice=row?.status==='confirmed'?'Google reservation receipt verified.':'The original attempt needs checking. No booking confirmation is claimed.';reportReservation(row);}
    catch(e){if(active()){failure=e.message;needsRead=true;if(['PROJECT_CALENDAR_BUSY','PROJECT_CALENDAR_CONFLICT','PROJECT_CALENDAR_INPUT','PROJECT_CALENDAR_CONNECTION_REQUIRED'].includes(e.code))pendingWrite=null;else if(pendingWrite)pendingWrite.checked=false;}}
    finally{if(active()){busy=false;report();paint();}}
  }
  async function reconcile(reservationId){if(!active()||busy||!value?.canManage||needsRead)return;const row=value.reservations.find(r=>r.id===reservationId);if(!row)return;await mutate(async()=>{const result=await client.reconcile(row.submissionId,row.id,value.version);if(result.reservation?.id===row.id)reportReservation(result.reservation);return result;},'Original reservation receipt checked. The current saved outcome is shown.');}
  async function connect(includeTasks = false, replaceAttemptId) {
    if (!canAuthorize() || (replaceAttemptId ? interruptedSignIn()?.attemptId !== replaceAttemptId : value.pending) ||
        (!replaceAttemptId && !includeTasks && value.connection)) return false;
    try {
      popup?.close();
      popup = win.open('about:blank','phantomforce-project-calendar','popup,width=560,height=760');
    } catch {
      popup = null;
    }
    if (!popup) {
      failure = 'Allow the Google sign-in window, then choose Connect again.';
      paint();
      return false;
    }
    busy = true;
    failure = notice = '';
    paint();
    try {
      const result = await client.start(value.version, includeTasks, replaceAttemptId);
      if (!active()) return;
      authorization = result;
      completion = null;
      value = { ...value, version: result.version, state: 'authorizing',
        pending: { attemptId: result.attemptId, phase: 'pending', expiresAt: result.expiresAt, ...(includeTasks ? {includeTasks: true} : {}) } };
      popup.location.href = result.authorizationUrl;
      notice = includeTasks ? 'Finish granting Google Tasks access in the opened window.' :
        'Complete Google sign-in in the opened window. No project will be reserved automatically.';
      return true;
    } catch (e) {
      if (active()) {
        failure = e.message;
        needsRead = true;
        authorization = null;
        try { popup?.close(); } catch {}
        popup = null;
      }
      return false;
    } finally {
      if (active()) {
        busy = false;
        report();
        paint();
      }
    }
  }
  function receive(event){const data=event.data;if(!active()||!client.active()||!authorization||event.source!==popup||event.origin!==authorization.callbackOrigin||data?.protocol!=='phantomforce.gmail-oauth.v1'||data?.type!=='authorization_response'||data.state!==authorization.state)return;const original=authorization;authorization=null;try{popup?.close();}catch{}popup=null;if(data.error||!text(data.code,8192)||!data.code){failure='Google sign-in was not completed. Refresh before trying again.';needsRead=true;paint();return;}completion={attemptId:original.attemptId,state:original.state,code:data.code};void complete();}
  async function complete() {
    if (!active() || busy || !value?.canManage || !completion) return;
    const fields = completion;
    busy = true;
    failure = notice = '';
    paint();
    try {
      const result = await client.complete(fields);
      if (!active()) return;
      value = result;
      completion = null;
      needsRead = false;
      notice = result.settings.calendarId ? 'Google sign-in checked.' : 'Google sign-in checked. Select an owned calendar to pull events.';
    } catch (e) {
      if (!active()) return;
      failure = e.message;
      needsRead = true;
      // Check durable state before deciding whether the original response can be retried.
      try {
        const current = await client.load();
        if (!active()) return;
        value = current;
        needsRead = false;
        if (current.pending?.phase === 'exchanging' || (current.pending && current.pending.attemptId !== fields.attemptId)) {
          completion = null;
        } else if (!current.pending && current.connection) {
          // The server may have saved this exact OAuth completion before its response was lost.
          // The completion endpoint is idempotent for the original attempt, so replay it once
          // and clear the warning only when that durable result is returned successfully.
          try {
            const recovered = await client.complete(fields);
            if (!active()) return;
            value = recovered;
            completion = null;
            needsRead = false;
            failure = '';
            notice = recovered.settings.calendarId
              ? 'Google sign-in checked.'
              : 'Google sign-in checked. Select an owned calendar to pull events.';
          } catch {
            // Keep the exact completion available for an explicit retry if confirmation is still unavailable.
          }
        } else if (!current.pending) {
          completion = null;
        }
      } catch {
        // The panel Refresh button can check an unavailable connection again.
      }
    } finally {
      if (active()) {
        busy = false;
        report();
        paint();
      }
    }
  }
  client=createProjectCalendarClient({...options,isActive:active,onInvalidate:reason=>{if(!active())return;controller.destroy();if(reason?.kind==='authority')options.onDenied?.(reason);else options.onInvalidate?.(reason);}});win?.addEventListener('message',receive);refreshButton.addEventListener('click',()=>void refresh());void refresh();return controller;
}
