/** Actual public static gateway, synthetic loopback callback only. */
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp,mkdir,writeFile } from 'node:fs/promises';
import { createServer,request } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
let checks=0;const check=(value,label)=>{assert.ok(value,label);checks++;};
const secret='synthetic-proxy-signature-only',body=Buffer.from(JSON.stringify({object:'page',entry:[],padding:'X'.repeat(7*1024*1024)})),signature='sha256='+createHmac('sha256',secret).update(body).digest('hex');let accepted=0;
const api=createServer(async(req,res)=>{const chunks=[];for await(const chunk of req)chunks.push(chunk);const bytes=Buffer.concat(chunks);const valid=req.headers['x-hub-signature-256']==='sha256='+createHmac('sha256',secret).update(bytes).digest('hex');if(req.method==='POST')accepted++;res.writeHead(req.method==='POST'&&!valid?403:200,{'content-type':'application/json','referrer-policy':'no-referrer','cache-control':'private, no-store'});res.end(JSON.stringify({path:req.url,bytes:bytes.length,signatureMatches:valid}));});api.listen(0,'127.0.0.1');await once(api,'listening');
const reserve=createServer();reserve.listen(0,'127.0.0.1');await once(reserve,'listening');const port=reserve.address().port;await new Promise(done=>reserve.close(done));
const root=await mkdtemp(path.join(tmpdir(),'pf-meta-proxy-'));await mkdir(path.join(root,'app'));await writeFile(path.join(root,'app','index.html'),'SYNTHETIC_APP');
const child=spawn(process.execPath,['ops/admin-live/admin-static-server.mjs','--root',root,'--host','127.0.0.1','--port',String(port),'--api',`http://127.0.0.1:${api.address().port}`],{windowsHide:true,stdio:['ignore','pipe','pipe']});const exited=once(child,'exit');let output='';
await new Promise((done,reject)=>{const timer=setTimeout(()=>reject(Error('Synthetic proxy did not start')),10000);child.once('error',reject);child.stdout.on('data',chunk=>{output+=chunk;if(output.includes('phantomforce-admin-static serving')){clearTimeout(timer);done();}});child.stderr.on('data',chunk=>output+=chunk);});
function send(route,{method='GET',bytes,headers={}}={}){return new Promise((done,reject)=>{const req=request({host:'127.0.0.1',port,path:route,method,agent:false,headers:{...headers,...(bytes?{'content-length':String(bytes.length)}:{})}},res=>{const chunks=[];res.on('data',chunk=>chunks.push(chunk));res.on('end',()=>done({status:res.statusCode,headers:res.headers,body:Buffer.concat(chunks).toString('utf8')}));});req.on('error',reject);req.setTimeout(10000,()=>req.destroy(Error('Synthetic proxy request timed out')));req.end(bytes);});}
try{
 const delivered=await send('/api/native-meta/callbacks/123456/webhook',{method:'POST',bytes:body,headers:{'content-type':'application/json','x-hub-signature-256':signature}});check(delivered.status===200,'An allowed 7MiB callback is not rejected by a smaller outer gateway cap');const receipt=JSON.parse(delivered.body);check(receipt.bytes===body.length&&receipt.signatureMatches,'The gateway preserves original signed bytes and signature header');check(accepted===1,'The synthetic upstream receives exactly one accepted callback');
 check(delivered.headers['referrer-policy']==='no-referrer'&&delivered.headers['cache-control']==='no-store','Callback response privacy is preserved through the gateway');
 const status=await send('/api/native-meta/deletion-status/'+'A'.repeat(43));check(status.status===200&&status.headers['referrer-policy']==='no-referrer','Human deletion status keeps its explicit no-referrer policy');
 const before=accepted,tooLarge=Buffer.alloc(8*1024*1024+1,88);let denied;try{denied=await send('/api/native-meta/callbacks/123456/webhook',{method:'POST',bytes:tooLarge,headers:{'content-type':'application/json'}});}catch(error){check(['ECONNRESET','EPIPE'].includes(error.code),'Oversized streaming input is closed without an acknowledgment');}if(denied)check(denied.status===413,'Callbacks over8MiB are rejected');check(accepted===before,'Rejected oversized callback never reaches the API');
 check(!output.includes(signature)&&!output.includes(secret),'No signed payload material appears in gateway logs');
 console.log(`PASS native Meta static proxy: ${checks} checks; actual HTTP gateway, raw HMAC bytes and exact private response headers.`);
}finally{child.kill();await exited;api.closeAllConnections();await new Promise(done=>api.close(done));}
