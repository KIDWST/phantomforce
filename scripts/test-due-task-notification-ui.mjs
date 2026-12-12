import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {renderDueTaskNotifications} from '../app/js/due-task-notifications.js';

const appOrigin = 'https://app.phantomforce.online';
const endpoint = 'https://example.invalid/check-phone-alert';
const hash = createHash('sha256').update(endpoint).digest('hex');
const button = Object.assign(new EventTarget(), {hidden:true});
const status = {};
const calls = [];
let inGesture = false, saved = false, current = null, due = 'connection_required';
const subscription = {
  endpoint, unsubscribe:async()=>{current=null;return true;},
  toJSON:()=>({endpoint,expirationTime:null,keys:{auth:'fixture',p256dh:'fixture'}}),
};
const registration = {
  active:{scriptURL:appOrigin+'/app/due-task-push-sw.js'},scope:appOrigin+'/app/',
  pushManager:{
    getSubscription:async()=>current,
    subscribe:({applicationServerKey,userVisibleOnly})=>{
      assert(inGesture, 'subscribe starts directly in the gesture');
      assert(userVisibleOnly && applicationServerKey.length===65);
      current=subscription;
      return Promise.resolve(current);
    },
  },
};
const host = Object.assign(new EventTarget(), {
  navigator:{userAgent:'iPhone',standalone:true,serviceWorker:{getRegistration:async()=>registration}},
  isSecureContext:true,PushManager:{},Notification:{permission:'default'},crypto,atob,
  location:{origin:appOrigin},
});
const root = {ownerDocument:{defaultView:host},querySelector:s=>s.includes('toggle')?button:status,replaceChildren(){}};
const member = {ok:true,tenant_id:'client-chicagoshots',canManage:true};
const panel = renderDueTaskNotifications(root,{
  getTenant:()=>member.tenant_id,eventTarget:host,getDueState:()=>due,
  fetcher:async(url,request)=>{
    assert.equal(request.headers['x-phantomforce-business'],member.tenant_id);
    calls.push(request.method+' '+url.split('/').at(-1));
    if (request.method==='GET') return Response.json({...member,available:true,vapidPublicKey:Buffer.alloc(65,4).toString('base64url'),deviceFingerprints:saved?[hash]:[]});
    assert.equal(JSON.parse(request.body).endpoint,endpoint);
    saved=url.endsWith('/subscribe');
    return Response.json(member);
  },
});
async function until(condition) {
  for (let i=0; i<50&&!condition(); i++) await new Promise(resolve=>setTimeout(resolve,0));
  assert(condition(), 'the notification control settled');
}
function tap() { inGesture=true;button.dispatchEvent(new Event('click'));inGesture=false; }
await until(()=>!button.hidden);
assert.deepEqual(calls,['GET notifications']);
tap();
await until(()=>button.textContent.includes('Turn off'));
assert.deepEqual(calls,['GET notifications','POST subscribe']);
assert.match(status.textContent,/Connect Google Tasks/);
due='ready';panel.update();
assert.match(status.textContent,/8:00 a\.m\./);
tap();
await until(()=>button.textContent.includes('Turn on'));
assert.deepEqual(calls,['GET notifications','POST subscribe','POST unsubscribe']);
assert.equal(current,null);
panel.destroy();
const handlers = new Map();
let notification, opened, pending;
const self = {
  addEventListener:(type,callback)=>handlers.set(type,callback),
  location:new URL(appOrigin+'/app/due-task-push-sw.js'),
  registration:{showNotification:async(title,options)=>{notification={title,...options};}},
  clients:{matchAll:async()=>[],openWindow:async route=>{opened=route;}},
};
const worker = readFileSync(new URL('../app/due-task-push-sw.js',import.meta.url),'utf8');
runInNewContext(worker,{self,URL});
assert(!handlers.has('fetch'));
const waitUntil = promise => {pending=promise;};
handlers.get('push')({waitUntil,data:{json:()=>({body:'3 tasks need your attention.'})}});
await pending;
assert.equal(notification.body,'3 tasks need your attention.');
handlers.get('notificationclick')({waitUntil,notification:{close(){}}});
await pending;
assert.equal(opened,appOrigin+'/app/index.html#page/business-calendar');
console.log('PASS phone alert opt-in, direct subscription gesture, removal, push handling, and Calendar click.');
