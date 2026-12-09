import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { parse } from 'acorn';
const source=readFileSync(new URL('../app/js/medialab.js',import.meta.url),'utf8'),ast=parse(source,{ecmaVersion:'latest',sourceType:'module'});
const functions=new Map(ast.body.map(node=>node.type==='ExportNamedDeclaration'?node.declaration:node).filter(node=>node?.type==='FunctionDeclaration').map(node=>[node.id.name,source.slice(node.start,node.end)]));
const names=['nativeMediaScope','captureMediaScope','mediaScopeCurrent','pauseScopedVideo','saveMediaDraftScope','disposeMediaStudio','syncMediaStudioScope','mediaAssetRequest','mediaBlobUrl','assetBlobUrl','localAssetBlobUrl','localAssetThumbnailBlobUrl','mediaAssetMutation','uploadAsset','patchAsset','assetLifecycle','assetCatalogueQueryKey','catalogueKind','loadAssetCatalogue','resetAssetCatalogueQuery','isOwnerMediaWorkspace'];
const context={console,URL,URLSearchParams,AbortController,Uint8Array,TextDecoder,setTimeout,clearTimeout,Map,Set,JSON,Promise,structuredClone,
 ctx:{session:{database:true,orgId:'client-chicagoshots',orgRole:'owner',userId:'synthetic-A',sessionId:'session-A'}},tenant:'client-chicagoshots',token:'synthetic-A',nativeSession:'session-A',
 mediaActiveScope:'',mediaGeneration:0,mediaScopeDrafts:new Map(),mediaRoots:new Map(),mediaRequests:new Set(),scopedMediaBlobs:new Map(),assetCatalogueFetchSeq:0,localAssetsFetchSeq:0,pendingJobControllers:new Map(),MEDIA_PAGE_LIMIT:120,MEDIA_MAX_PAGES:20,MEDIA_MAX_ROWS:2000,
 session:{assets:[],tab:'assets',edit:null},genState:{prompt:'',negative:'',ref:null},editState:{brightness:100},mlComposition:{layers:[]},mlLayerEffects:{},mlEditHistory:[],mlEditFuture:[],mlAssetPicker:{},mlLayerClipboard:[],mlLastEditId:null,vcHost:null,vcMounted:null,activeDrawer:null,mlInlineAssetsSyncedKind:null,mlEditKeyHandler:null,mlEditResizeHandler:null,localAssetsState:{},mlAssetCache:{},pendingJobs:[],recentMediaJobs:[],pendingJobsLoadedTenant:'',pendingJobsError:'',
 assetCatalogueState:{queryKey:'',loadingKey:'',cloud:[],local:[],browserLocal:[],source:'cloud',view:'library',search:'',kind:'all',sort:'newest',selected:new Set(),detailKey:'',upload:{}},
 document:{removeEventListener(){}},window:{removeEventListener(){}},freshEditState:()=>({brightness:100}),freshComposition:()=>({layers:[]}),renderMediaStudio(){},catalogueRow(key){return context.assetCatalogueState.cloud.find(asset=>`cloud:${asset.id}`===key);},currentTenantId(){return context.tenant;},accessSession:{token:()=>context.token,get:()=>({sessionId:context.nativeSession})},assetsAvailable:()=>context.ctx.session.database,
};
vm.createContext(context);vm.runInContext(names.map(name=>{assert.ok(functions.has(name),name);return functions.get(name);}).join('\n'),context);
context.mediaActiveScope=context.nativeMediaScope();
let checks=0;const check=(condition,label)=>{assert.ok(condition,label);checks++;},root={isConnected:false},options={},requests=[];
const row=(id)=>({id,kind:'image',title:id});
let mode='pages';context.fetch=async(path,init)=>{
 requests.push({path,init});const url=new URL(path,'http://fixture');
 if(mode==='pages')return Response.json({ok:true,assets:url.searchParams.has('cursor')?[row('second'),row('first')]:[row('first')],next_cursor:url.searchParams.has('cursor')?null:'page-2'});
 if(mode==='focused')return url.pathname.endsWith('/exact-file')?Response.json({ok:true,asset:row('exact-file')}):Response.json({ok:true,assets:[row('first')],next_cursor:'page-2'});
 if(mode==='failure')return new Response('unavailable',{status:503});
 if(mode==='cycle')return Response.json({ok:true,assets:[row('cycle')],next_cursor:'page-2'});
 if(mode==='cap'){const n=Number(url.searchParams.get('cursor')||0);return Response.json({ok:true,assets:Array.from({length:120},(_,i)=>row(`${n}-${i}`)),next_cursor:String(n+1)});}
 if(mode==='upload')return Response.json({ok:true,asset:{id:'uploaded'}});
 throw Error('Unhandled synthetic mode');
};
await context.loadAssetCatalogue(root,options);check(context.assetCatalogueState.cloud.length===1&&context.assetCatalogueState.nextCursor==='page-2','first real page retains native continuation');
await context.loadAssetCatalogue(root,options,false,true);check(context.assetCatalogueState.cloud.length===2&&context.assetCatalogueState.nextCursor===null,'explicit next page merges unique saved records');
check(new URL(requests[1].path,'http://fixture').searchParams.get('cursor')==='page-2','exact issued cursor dispatched');
check(requests.every(({init})=>init.headers.Authorization==='Bearer synthetic-A'&&init.headers['x-phantomforce-session']==='session-A'&&init.headers['x-phantomforce-business']==='client-chicagoshots'&&init.redirect==='error'),'native request captures exact headers and forbids redirects');
mode='failure';await context.loadAssetCatalogue(root,options,true);check(context.assetCatalogueState.error.includes('unavailable')&&context.assetCatalogueState.cloud.length===0,'failure is an unavailable source, never an authoritative empty library');
mode='pages';await context.loadAssetCatalogue(root,options,true);check(context.assetCatalogueState.cloud.length===1&&!context.assetCatalogueState.error,'explicit retry recovers genuine saved records');
mode='cycle';await context.loadAssetCatalogue(root,options,false,true);check(context.assetCatalogueState.error.includes('could not be verified')&&context.assetCatalogueState.cloud.length===1,'repeated cursor is refused without replacing already authorized records');
mode='cap';await context.loadAssetCatalogue(root,options,true);for(let n=0;n<25&&context.assetCatalogueState.nextCursor;n++)await context.loadAssetCatalogue(root,options,false,true);check(context.assetCatalogueState.cloud.length===2000&&context.assetCatalogueState.capped&&!context.assetCatalogueState.nextCursor,'bounded page merge stops at disclosed row cap');
mode='focused';context.assetCatalogueState.focusAssetId='exact-file';await context.loadAssetCatalogue(root,options);check(context.assetCatalogueState.detailKey==='cloud:exact-file'&&context.assetCatalogueState.nextCursor==='page-2','Files opens an exact authorized asset outside the current page');
mode='upload';const uploaded=await context.uploadAsset('data:image/png;base64,AAAA','fixture.png',{source:'upload',onDuplicate:'skip'});check(uploaded.ok&&uploaded.asset.id==='uploaded'&&JSON.parse(requests.at(-1).init.body).name==='fixture.png','native upload retains acknowledged source identity');

let finish,read=false,cancelled=false;context.fetch=(_path,init)=>new Promise(resolve=>{finish=()=>resolve({ok:false,status:403,body:{cancel(){cancelled=true;return new Promise(()=>{});}},json(){read=true;throw Error('denied body must not be read');}});context.heldSignal=init.signal;});
const old=context.mediaAssetRequest('/orgs/client-chicagoshots/assets');context.tenant='client-other';context.ctx.session={...context.ctx.session,orgId:context.tenant};context.syncMediaStudioScope();context.assetCatalogueState.cloud=[row('new-private-B')];finish();await assert.rejects(old);checks++;
check(!read&&!cancelled&&context.assetCatalogueState.cloud[0].id==='new-private-B','stale A denial cannot read private body or purge replacement B');
context.fetch=async()=>({ok:false,status:401,body:{cancel(){cancelled=true;return new Promise(()=>{});}},json(){read=true;throw Error('must not read');}});
await assert.rejects(context.mediaAssetRequest('/orgs/client-other/assets'),error=>error.status===401);checks++;
check(cancelled&&!read&&context.assetCatalogueState.cloud.length===0&&context.assetCatalogueState.denied,'current HTML/held denial purges private listing before body settles');

const initial=context.nativeMediaScope();context.session={assets:[{id:'local-B',url:'blob:B'}],edit:{id:'unsaved-B',url:'blob:B'},tab:'edit',editMode:'photo'};context.editState={brightness:132};context.mlComposition={layers:[{id:'private-layer-B'}]};context.assetCatalogueState.browserLocal=[{id:'folder-B',previewUrl:'blob:B'}];
context.ctx.session={...context.ctx.session,userId:'replacement-user',sessionId:'session-C'};context.nativeSession='session-C';context.syncMediaStudioScope();
check(context.session.assets.length===0&&!context.session.edit&&context.mlComposition.layers.length===0,'same business replacement identity gets isolated editor and local source state');
context.ctx.session={...context.ctx.session,userId:'synthetic-A',sessionId:'session-A'};context.nativeSession='session-A';context.syncMediaStudioScope();
check(context.nativeMediaScope()===initial&&context.session.edit.id==='unsaved-B'&&context.editState.brightness===132&&context.mlComposition.layers[0].id==='private-layer-B','return to exact original scope restores its unfinished photo/layer draft');
check(context.assetCatalogueState.browserLocal[0].id==='folder-B'&&context.assetCatalogueState.cloud.length===0,'selected folder preserved only in original scope; remote listing revalidates');
let pauses=0,removes=0,cancels=0;const host={querySelector:s=>s.includes('cancel')?{click(){cancels++;}}:{textContent:'❚❚',click(){pauses++;}},querySelectorAll:()=>[{pause(){pauses++;}}],remove(){removes++;}};context.vcHost=host;context.vcMounted={id:'original-timeline'};context.mediaRoots.set(root,{scope:context.captureMediaScope()});root.replaceChildren=()=>{};context.disposeMediaStudio(root);
check(pauses===2&&cancels===1&&removes===1&&context.mediaScopeDrafts.get(initial).vcMounted.id==='original-timeline','dispose pauses/detaches the origin timeline while preserving its exact draft capsule');
check(!context.mediaScopeCurrent({key:initial,generation:context.mediaGeneration-1}),'disposed asynchronous callbacks are fenced by generation');

const html=functions.get('assetCatalogueHtml');check(html.includes('data-catalog-load-more')&&html.includes('data-catalog-retry')&&html.includes('Saved files could not be verified'),'actual renderer exposes pagination and truthful failure recovery');
check(functions.get('renderMediaStudio').includes('syncMediaStudioScope()')&&functions.get('ensureVideoEditor').includes('capsuleKey === nativeMediaScope()'),'actual editor mount and export callback share native scope boundary');
check(functions.get('renderEdit').includes('!mediaScopeCurrent(scope) || !body.isConnected'),'actual asynchronous photo save/edit callbacks check retained scope before local publication');
console.log(JSON.stringify({ok:true,suite:'medialab-assets-scope',checks,syntheticOnly:true,providerCalls:0,realStorageWrites:0}));
