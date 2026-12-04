import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { videoEditReadiness, waitForVideoFrame } from '../app/js/videocut-readiness.js';

assert.equal(videoEditReadiness([]).ready, false);
assert.equal(videoEditReadiness([{ ready: 'ready' }, { ready: 'loading' }]).ready, false);
assert.equal(videoEditReadiness([{ ready: 'ready' }, { ready: 'error' }]).ready, false);
assert.equal(videoEditReadiness([{ ready: 'ready' }]).ready, true);
assert.equal(videoEditReadiness([{ ready: 'ready' }], { exporting: true }).ready, false);
assert.equal(videoEditReadiness([{ ready: 'ready' }], { supported: false }).ready, false);
assert.equal(videoEditReadiness([{ ready: 'ready', url: 'blob:fixture' }]).temporary, 1);
const video = Object.assign(new EventTarget(), { readyState: 1, videoWidth: 0, seeking: false, error: null });
assert.equal(videoEditReadiness([{ ready: 'ready', kind: 'video', el: video }]).ready, false, 'Metadata alone does not enable video export');
let frameReleased = false;
const frame = waitForVideoFrame(video, { timeoutMs: 1000 }).then(() => { frameReleased = true; });
video.dispatchEvent(new Event('loadedmetadata')); await Promise.resolve(); assert.equal(frameReleased, false);
Object.assign(video, { readyState: 2, videoWidth: 640, seeking: true });
video.dispatchEvent(new Event('loadeddata')); await Promise.resolve(); assert.equal(frameReleased, false, 'Seeking cannot start the recording clock');
video.seeking = false; video.dispatchEvent(new Event('seeked')); await frame;
assert.equal(videoEditReadiness([{ ready: 'ready', kind: 'video', el: video }]).ready, true);
const cancellation = new AbortController(); video.readyState = 1;
const pending = waitForVideoFrame(video, { signal: cancellation.signal }); cancellation.abort();
await assert.rejects(pending, { name: 'AbortError' });
await assert.rejects(waitForVideoFrame(video, { timeoutMs: 5 }), /still buffering/);
const failed = waitForVideoFrame(video); video.dispatchEvent(new Event('error'));
await assert.rejects(failed, /could not be decoded/);

const root = fileURLToPath(new URL('../', import.meta.url));
const artifacts = path.join(root, 'tmp', 'videocut-usability', new Date().toISOString().replace(/[:.]/g, '-'));
mkdirSync(artifacts, { recursive: true });
const chrome = [process.env.CHROME_PATH, 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].filter(Boolean).find(existsSync);
assert.ok(chrome, 'An isolated headless browser is required.');
const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'self' data: blob:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'"><link rel="stylesheet" href="/app/phantom.css"><link rel="stylesheet" href="/app/creator-studio.css"><style>:root{--line:#35465a;--ink:#eef4ff;--dim:#aac0d6;--neon:#aeff69}body{margin:0;padding:16px;background:#0d1420;color:var(--ink);font:16px system-ui}#outside{margin-bottom:16px}</style></head><body><button id="outside">Outside editor</button><main id="mount"></main><pre id="result"></pre><script type="module">
import { mountVideoEditor } from '/app/js/videocut.js';
const checks=[], wait=ms=>new Promise(r=>setTimeout(r,ms));
const check=(value,label)=>{if(!value)throw Error(label);checks.push(label)};
const until=async(test,label)=>{for(let i=0;i<80;i++){if(test())return;await wait(30)}throw Error(label)};
const q=s=>document.querySelector(s);
const svg='<svg xmlns="http://www.w3.org/2000/svg" width="120" height="240"><rect width="120" height="240" fill="#2167c1"/><circle cx="60" cy="35" r="20" fill="#f6bd64"/></svg>';
let editor;
try{
 editor=mountVideoEditor(q('#mount'),{tenantId:'synthetic-videocut-fixture',esc:s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))});
 check(q('[data-vc-export-btn]').disabled,'An empty edit cannot export');
 check(!q('[data-vc-start]').hidden,'The empty preview exposes a file chooser');
 check(q('[data-vc-scrub]').tabIndex===0,'The seek bar is keyboard reachable');
 const transfer=new DataTransfer();transfer.items.add(new File([svg],'portrait.svg',{type:'image/svg+xml'}));
 q('[data-vc-dropzone]').dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:transfer}));
 await until(()=>q('[data-vc-ins-fit]')&&!q('[data-vc-export-btn]').disabled,'Dropped photo did not finish loading');
 check(q('[data-vc-ins-fit]').value==='contain','A newly imported portrait preserves its whole source');
 check(q('[data-vc-start]').hidden,'The import prompt clears after adding media');
 const seek=q('[data-vc-scrub]');seek.focus();seek.dispatchEvent(new KeyboardEvent('keydown',{key:'End',bubbles:true,cancelable:true}));await wait(80);
 check(Number(seek.getAttribute('aria-valuenow'))===3,'End seeks to the actual timeline end');
 seek.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft',bubbles:true,cancelable:true}));await wait(80);
 check(Number(seek.getAttribute('aria-valuenow'))===2,'ArrowLeft seeks one second');
 check(seek.getAttribute('aria-valuetext').includes('of'),'Seek position is announced in useful time units');
 q('#outside').focus();const outsideKey=new KeyboardEvent('keydown',{key:'s',code:'KeyS',bubbles:true,cancelable:true});q('#outside').dispatchEvent(outsideKey);
 check(!outsideKey.defaultPrevented,'Editor shortcuts do not intercept work outside the editor');
 q('[data-vc-title]').value='Saved fixture edit';q('[data-vc-title]').dispatchEvent(new Event('input',{bubbles:true}));await wait(430);
 check(JSON.parse(localStorage.getItem('pf.phantomcut.project.v1:synthetic-videocut-fixture')).title==='Saved fixture edit','Project changes save after direct text editing');
 editor.addClip('photo','data:image/png;base64,bm90LWEtcmVhbC1pbWFnZQ==','Broken synthetic photo');
 await until(()=>q('[data-vc-readiness]').textContent.includes('could not load'),'Failed media was not reported');
 check(q('[data-vc-export-btn]').disabled,'Failed media blocks export instead of delivering a blank shot');
 check(!q('[data-vc-export-btn]').textContent.includes('MP4'),'Export names the actual supported file format');
 const broken=[...q('[data-vc-timeline]').querySelectorAll('[data-vc-clip]')].at(-1);broken.querySelector('[data-vc-del]').click();
 check(!q('[data-vc-export-btn]').disabled,'Removing failed media restores export readiness');
 check(document.documentElement.scrollWidth<=innerWidth+1,'Editor controls stay inside the viewport');
 q('#result').textContent=JSON.stringify({ok:true,checks,width:innerWidth});
}catch(error){q('#result').textContent=JSON.stringify({ok:false,checks,error:error.stack})}
window.fixtureDone=true;
</script></body></html>`;
const server = createServer((request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1');
  if (url.pathname === '/fixture') { response.writeHead(200, { 'content-type': 'text/html' }); response.end(html); return; }
  const allowed = new Set(['/app/phantom.css','/app/creator-studio.css','/app/js/videocut.js','/app/js/videocut-readiness.js']);
  if (!allowed.has(url.pathname)) { response.writeHead(404); response.end(); return; }
  response.writeHead(200, { 'content-type': url.pathname.endsWith('.js') ? 'text/javascript' : 'text/css', 'cache-control': 'no-store' });
  response.end(readFileSync(path.join(root, url.pathname)));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const receipts=[];
try {
  for (const width of [390, 1440]) {
    const profile = path.join(artifacts, 'owned-profile-' + width), screenshot = path.join(artifacts, 'editor-' + width + '.png');
    const result = await new Promise((resolve,reject) => {
      const child=spawn(chrome,['--headless=new','--no-first-run','--no-default-browser-check','--disable-extensions','--disable-background-networking','--disable-component-update','--user-data-dir='+profile,'--window-size='+width+',1100','--virtual-time-budget=6500','--screenshot='+screenshot,'--dump-dom',`http://127.0.0.1:${server.address().port}/fixture`],{windowsHide:true,stdio:['ignore','pipe','ignore']});
      let output='';const timer=setTimeout(()=>{child.kill();reject(Error('Owned browser timed out'))},25000);
      child.stdout.on('data', chunk=>output+=chunk);child.once('error',reject);child.once('exit',code=>{clearTimeout(timer);code===0?resolve(output):reject(Error('Browser exit '+code))});
    });
    const raw=result.match(/<pre id="result">([^<]+)<\/pre>/)?.[1];
    assert.ok(raw,'The actual editor fixture must complete');
    const receipt=JSON.parse(raw.replaceAll('&quot;','"').replaceAll('&amp;','&').replaceAll('&gt;','>').replaceAll('&lt;','<'));
    assert.equal(receipt.ok,true,receipt.error);receipts.push(receipt);
  }
  const report={ok:true,suite:'videocut-usability',hiddenOwnedProfiles:true,loopbackOnly:true,receipts,artifacts};
  writeFileSync(path.join(artifacts,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
} finally { await new Promise(resolve=>server.close(resolve)); }
