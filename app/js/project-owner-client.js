/* Shared native owner transport for project review and proposed pricing. */
const BASES = new Set(['/api/business-workspaces/project-intelligence', '/api/business-workspaces/project-pricing', '/api/business-workspaces/project-calendar', '/api/business-workspaces/project-handoff', '/api/business-workspaces/chicagoshots-sources']);
const CALENDAR_ERRORS = { PROJECT_CALENDAR_BUSY:'This interval conflicts with a saved reservation or a busy calendar event. Choose another interval.', PROJECT_CALENDAR_CONFLICT:'The calendar or original request changed. Refresh and review the current source.', PROJECT_CALENDAR_CONNECTION_REQUIRED:'Connect and select the original owned Google Calendar before checking this reservation.', PROJECT_CALENDAR_SETUP_REQUIRED:'Configure a Google Calendar application before connecting.', PROJECT_CALENDAR_INPUT:'Check the project calendar fields.', PROJECT_CALENDAR_CAPACITY:'Calendar capacity has been reached. Existing reservations were preserved.',
  PROJECT_CALENDAR_UNAVAILABLE:'Google Calendar could not be checked. Refresh before retrying.',
  PROJECT_CALENDAR_VIEW_CHANGED:'Calendar settings changed while you were working. Refresh to see the current selection.',
  PROJECT_CALENDAR_AUTHORITY_UNAVAILABLE:'PhantomForce could not verify your account access. Refresh before retrying.',
  PROJECT_CALENDAR_TASKS_ACCOUNT_MISMATCH:'Choose the Google account already connected to this calendar.',
  PROJECT_CALENDAR_PROVIDER_AUTHORITY:'Google could not verify the requested access.',
  PROJECT_CALENDAR_EVENT_CONFLICT:'This event changed in Google Calendar while you were editing.',
  PROJECT_CALENDAR_EVENT_NOT_EDITABLE:'Google Calendar no longer allows this event to be edited here.',
  PROJECT_CALENDAR_EVENT_REQUEST_CONFLICT:'A different event was saved for this request. Check Google Calendar before trying again.',
  PROJECT_CALENDAR_EVENT_UNCONFIRMED:'Google Calendar did not confirm the save. Retry with the same details to check or finish it.',
  PROJECT_CALENDAR_PROVIDER_UNAVAILABLE:'PhantomForce could not finish checking access with Google.' };
const EVENTS = ['pf:business-switch-start', 'pf:session-change', 'pagehide'];
export const projectOwnerOpaque = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/u.test(value);
export const projectOwnerDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
export const projectOwnerText = (value, max) => typeof value === 'string' && value.length <= max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value);
export const projectOwnerInteger = (value, max = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(value) && value >= 0 && value <= max;
export const projectOwnerStamp = value => projectOwnerText(value,80) && /T.*(?:Z|[+-]\d{2}:\d{2})$/u.test(value) && Number.isFinite(Date.parse(value));
export const projectOwnerEscape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' })[char]);
export function projectOwnerFreeze(value) { if (value && typeof value === 'object') { Object.values(value).forEach(projectOwnerFreeze); Object.freeze(value); } return value; }
export function projectOwnerNonce() { const bytes = crypto.getRandomValues(new Uint8Array(32)); return btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replaceAll('=',''); }
export function projectOwnerContract() { return Object.assign(new Error('The saved project response could not be verified. Refresh before continuing.'), { code:'project_owner_contract' }); }
export function createProjectOwnerTransport(base, options) {
  if (!BASES.has(base)) throw projectOwnerContract();
  const { getTenant,getToken=()=>'',getSessionId=()=>'',getIdentity=()=>'',isActive=()=>true,eventTarget=globalThis.window,fetcher=(...args)=>fetch(...args),onInvalidate=()=>{} } = options;
  const tenant=getTenant(),identity=()=>JSON.stringify([getTenant(),getToken(),getSessionId(),getIdentity()]),captured=identity();
  if (tenant !== 'client-chicagoshots') throw projectOwnerContract();
  let disposed=false;const requests=new Set();
  const active=()=>{try{return !disposed&&isActive()&&identity()===captured;}catch{return false;}};
  function destroy(){if(disposed)return;disposed=true;requests.forEach(controller=>controller.abort());requests.clear();EVENTS.forEach(event=>eventTarget?.removeEventListener(event,onScope));eventTarget?.removeEventListener('storage',check);}
  function invalidate(reason){if(disposed)return;destroy();onInvalidate(reason);}
  function onScope(){invalidate({kind:'scope'});}
  function check(){if(!active())onScope();}
  EVENTS.forEach(event=>eventTarget?.addEventListener(event,onScope));eventTarget?.addEventListener('storage',check);
  async function request(path='',body){
    if(base.endsWith('/chicagoshots-sources')){
      const [route,query='']=path.split('?');const params=new URLSearchParams(query),keys=[...params.keys()];
      if(body!==undefined||!['/contacts','/deliverables'].includes(route)||new Set(keys).size!==keys.length||keys.some(key=>!['offset','limit','q','snapshot'].includes(key))||params.toString().length>1200||route==='/deliverables'&&keys.length||params.has('offset')&&!/^\d{1,5}$/u.test(params.get('offset'))||params.has('limit')&&!/^\d{1,2}$/u.test(params.get('limit'))||params.has('q')&&params.get('q').length>180||params.has('snapshot')&&!/^[a-f0-9]{64}$/u.test(params.get('snapshot')))throw projectOwnerContract();
    }else if(!(base.endsWith('/project-calendar') && path === '/due-tasks?refresh=1' && body === undefined) && !/^(?:\/[A-Za-z0-9_/-]*)?(?:\?offset=\d+)?$/u.test(path))throw projectOwnerContract();
    if(!active()){onScope();throw projectOwnerContract();}
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),20000);requests.add(controller);
    try{
      const response=await fetcher(base+path,{method:body===undefined?'GET':'POST',credentials:'same-origin',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',signal:controller.signal,
        headers:{'x-phantomforce-business':tenant,...(getToken()?{Authorization:`Bearer ${getToken()}`} :{}),...(getSessionId()?{'x-phantomforce-session':getSessionId()}:{}),...(body===undefined?{}:{'Content-Type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});
      if(!active()){onScope();throw projectOwnerContract();}
      if([401,403].includes(response.status)){
        try{const canceled=response.body?.cancel?.();void canceled?.catch?.(()=>{});}catch{}
        const error=Object.assign(new Error('Current workspace manager access is required.'),{status:response.status});invalidate({kind:'authority',status:response.status});throw error;
      }
      const reader=response.body?.getReader?.(),chunks=[];let size=0;
      if(reader){try{for(;;){const part=await reader.read();if(!active()){onScope();throw projectOwnerContract();}if(part.done)break;size+=part.value.byteLength;if(size>2*1024*1024){await reader.cancel();throw projectOwnerContract();}chunks.push(part.value);}}finally{reader.releaseLock();}}
      else{const bytes=new TextEncoder().encode(await response.text());if(bytes.length>2*1024*1024)throw projectOwnerContract();chunks.push(bytes);size=bytes.length;}
      if(!active()){onScope();throw projectOwnerContract();}
      const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
      let raw;try{raw=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}catch{throw projectOwnerContract();}
      if(!response.ok||raw?.ok!==true){const calendarCode=base.endsWith('/project-calendar')&&Object.hasOwn(CALENDAR_ERRORS,raw?.code)?raw.code:null;throw Object.assign(new Error(calendarCode?CALENDAR_ERRORS[calendarCode]:({400:'Check the requested fields before continuing.',409:'The saved project or settings changed. Refresh and review the current source.',429:'Please wait before trying again.'})[response.status]||'The original result could not be confirmed. Refresh before retrying.'),{status:response.status,...(calendarCode?{code:calendarCode}:{})});}
      if(raw.tenant_id!==tenant||typeof raw.canManage!=='boolean')throw projectOwnerContract();return raw;
    }catch(error){if(!active()){if([401,403].includes(error.status))throw error;onScope();throw projectOwnerContract();}if(error.status||error.code)throw error;throw new Error(base.endsWith('/project-calendar')?'PhantomForce could not confirm your Google Calendar status. Refresh to check whether the selection saved.':'The original result could not be confirmed. Refresh before retrying.');}
    finally{clearTimeout(timer);requests.delete(controller);}
  }
  return{active,destroy,request};
}
