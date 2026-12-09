import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { parse } from 'acorn';
const source=readFileSync(new URL('../app/js/contenthub.js',import.meta.url),'utf8'),ast=parse(source,{ecmaVersion:'latest',sourceType:'module'});
const functions=new Map(ast.body.map(node=>node.type==='ExportNamedDeclaration'?node.declaration:node).filter(node=>node?.type==='FunctionDeclaration').map(node=>[node.id.name,source.slice(node.start,node.end)]));
const names=['defaultPublishState','loadPublishState','savePublishState','suggestPublishCaption','enhancedPublishBrief','publishUnifiedPreview','buildPublishDraft','readDeliverablesSource','pullSyncedAssetsOnce','queueAssetSync','ensurePublishAssetSynced'];
let scope='native-A',tenant='client-chicagoshots',savedState=null,assets=[],renders=0,purges=0,syncResult={ok:false,error:'Synthetic unavailable'};
const context={console,URL,AbortController,Uint8Array,TextDecoder,setTimeout,clearTimeout,Map,Set,Date,JSON,Promise,Math,scope,
 CH_PUBLISH_STATE_KEY:'publish',PUBLISH_TONES:[['clean']],PUBLISH_FORMATS:[['auto','Auto-fit']],TYPES:{text:'Text post'},PGLYPH:{},
 loadSocialAccounts:()=>[],defaultPublishPlatforms:()=>['instagram'],normalizePlatformIds:ids=>ids.length?ids:['instagram'],localDateTimeValue:()=> '2027-01-01T10:00',
 workspaceStorageGetItem:()=>savedState,workspaceStorageSetItem:(_key,value)=>savedState=value,
 plat:id=>({id,name:id,color:'#333'}),svgIc:()=>'',socialStatus:()=> 'linked',publishTypeFor:()=> 'text',sourceMediaMarkup:()=>'<span>Media placeholder</span>',contentAssetDisplayUrl:asset=>asset?.url||'',publishScheduleIso:()=> '2027-01-01T16:00:00Z',
 creatorScope:()=>scope,assertCreatorScope:value=>{if(value!==scope)throw Object.assign(Error('Scope changed'),{name:'AbortError'});},currentTenantId:()=>tenant,
 ctx:{session:{sessionId:'native-A'}},session:{token:()=> 'synthetic'},assetPullState:{tenant:'',pulling:false,pulled:false},chSelection:new Set(['private-selection']),chLightbox:{private:true},chHandoffController:{destroy(){purges++;}},chDraftController:{destroy(){purges++;}},
 document:{createElement:()=>({})},chState:{tab:'library'},nativePublishTab:()=>tenant==='client-chicagoshots'?'direct':'publish',loadContentAssets:()=>assets,saveContentAssets:rows=>assets=rows,syncAssetUpload:async()=>syncResult,
 registerContentAsset:(row,options)=>{assert.equal(options.skipSync,true);assets.push(row);return{asset:row};},renderContentHub(){renders++;},
};
vm.createContext(context);vm.runInContext(names.map(name=>functions.get(name)).join('\n'),context);
let checks=0;const check=(condition,label)=>{assert.ok(condition,label);checks++;};
const blank=context.defaultPublishState();check(blank.cta===''&&blank.caption==='','new native post starts with genuinely blank user copy');
savedState=JSON.stringify({...blank,cta:'My saved invitation',caption:'My real ChicagoShots caption'});check(context.loadPublishState().cta==='My saved invitation'&&context.loadPublishState().caption==='My real ChicagoShots caption','saved authored caption and CTA are preserved');
const preview=context.publishUnifiedPreview(['instagram'],blank,null,{instagram:{}},String);check(preview.includes('Your caption preview appears here')&&!/PhantomForce|Human-approved|#AIContent|#SmallBusiness|\bready\b/u.test(preview),'blank connected-profile preview contains no invented copy, branding or readiness');
check(context.suggestPublishCaption(blank,null,['instagram'])===''&&context.enhancedPublishBrief(blank,null)==='','caption and description actions require actual brief/source input');
check(context.suggestPublishCaption({...blank,brief:'A real athlete portrait.'},null,['instagram'])==='A real athlete portrait.','explicit caption drafting retains only actual brief');
check(context.suggestPublishCaption({...blank,brief:'Actual film.',cta:'Ask about availability'},null,['facebook'])==='Actual film.\n\nAsk about availability','optional authored CTA is added without invented punctuation or tags');
check(context.suggestPublishCaption(blank,{kind:'post',post:{caption:'Actual saved source caption'}},['facebook'])==='Actual saved source caption','explicit source caption stays source-backed');
check(context.buildPublishDraft(blank,null,'draft').caption==='','saving an unfinished blank draft does not synthesize a caption');

const root={isConnected:true,replaceChildren(){purges++;}},opts={},requests=[],record=id=>({id,owner_scope:tenant,original_name:id+'.png',mime_type:'image/png',version:1,created_at:'2026-12-07T10:00:00Z'});
let mode='offline',badFile=false,deniedBodyRead=false,cancelled=false;
context.fetch=async(path,init)=>{requests.push({path,init});if(mode==='offline')return new Response('unavailable',{status:503});if(mode==='denied')return{ok:false,status:403,body:{cancel(){cancelled=true;return new Promise(()=>{});}},json(){deniedBodyRead=true;return new Promise(()=>{});}};
 const match=/\/assets\/([^/]+)\/file/u.exec(path);
 if(!match)return Response.json({ok:true,tenant_id:tenant,assets:[record('first'),record('second')]});
 if(badFile&&match[1]==='second')return new Response('failed original',{status:503});
 return Response.json({ok:true,tenant_id:tenant,asset:record(match[1]),image:'data:image/png;base64,AAAA'});
};
await context.pullSyncedAssetsOnce(root,opts);check(context.assetPullState.pulled===false&&context.assetPullState.error&&assets.length===0,'unavailable native source stays retryable without fake empty success');
const offlineRequests=requests.length;await context.pullSyncedAssetsOnce(root,opts);check(requests.length===offlineRequests,'parent repaint does not create an automatic retry loop');
mode='good';badFile=true;await context.pullSyncedAssetsOnce(root,opts,true);check(assets.length===1&&assets[0].syncedId==='first'&&context.assetPullState.error.includes('1 saved file'),'one unavailable original preserves the successful sibling and truthful partial status');
const fileReads=requests.filter(row=>row.path.includes('/file')).length;badFile=false;await context.pullSyncedAssetsOnce(root,opts,true);check(assets.length===2&&context.assetPullState.pulled&&!context.assetPullState.error,'explicit retry recovers missing original without a reload');
check(requests.filter(row=>row.path.includes('/file')).length===fileReads+1,'retry fetches only missing exact original IDs');
check(requests.every(({init})=>init.headers.Authorization==='Bearer synthetic'&&init.headers['x-phantomforce-session']==='native-A'&&init.headers['x-phantomforce-business']===tenant&&init.redirect==='error'),'native original reads retain exact authenticated workspace headers');

mode='denied';await context.pullSyncedAssetsOnce(root,opts,true);check(context.assetPullState.denied&&cancelled&&!deniedBodyRead&&purges>0,'current malformed/held403 purges private DOM before consuming denied body');check(assets.length===2,'current access denial preserves original local working records without displaying fallback');
let finish;context.fetch=()=>new Promise(resolve=>finish=resolve);mode='good';const stale=context.pullSyncedAssetsOnce(root,opts,true);scope='native-B';tenant='client-other';context.assetPullState={tenant:scope,pulling:false,pulled:true,error:'',denied:false};finish(new Response('<html>Denied A</html>',{status:403}));await stale;check(!context.assetPullState.denied&&context.assetPullState.tenant==='native-B','stale A denial cannot purge replacement B');
const cancelledRead=context.pullSyncedAssetsOnce(root,opts,true);const beforeCancelledRender=renders,beforeCancelledPulled=context.assetPullState.pulled;context.assetPullState.cancelled=true;context.assetPullState.controller.abort();finish(Response.json({ok:true,tenant_id:tenant,assets:[]}));await cancelledRead;check(renders===beforeCancelledRender&&context.assetPullState.pulled===beforeCancelledPulled,'same-value native scope cancellation cannot restore private DOM or claim a successful empty read');

assets=[{id:'local-original',title:'Real file',url:'data:image/png;base64,AAAA'}];syncResult={ok:false,error:'Synthetic upload failure'};await context.queueAssetSync('local-original');check(assets[0].url&&!assets[0].syncedId,'failed native backup retains local original without falsely marking backed up');
await assert.rejects(context.ensurePublishAssetSynced({kind:'asset',asset:assets[0]}));check(!assets[0].syncedId,'publishing transfer fails honestly instead of claiming upload success');
check(functions.get('renderContentLibrary').includes('data-ch-sync-assets')&&functions.get('renderContentHub').includes('assetPullState.denied'),'actual renderer exposes explicit source retry and denies private fallback');
check(!functions.get('wirePostPublish').includes('caption: suggestPublishCaption'),'Save/record/schedule handlers never silently write generated copy');
console.log(JSON.stringify({ok:true,suite:'contenthub-source-recovery',checks,syntheticOnly:true,providerCalls:0,externalPosts:0}));
