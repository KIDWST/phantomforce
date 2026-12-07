/** Actual PhantomStore renderer/handlers; synthetic fetches, no checkout or account data. */
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createContext,runInContext} from 'node:vm';
const source=readFileSync(new URL('../app/js/phantomstore.js',import.meta.url),'utf8').replace(/^import [^\r\n]+\r?\n/gm,'').replace(/^export /gm,'');
let checks=0;
const check=(value,label)=>{assert(value,label);checks++;};
function fixture(){
 const requests=[],opened=[],navigated=[],renders=[];
 const root={innerHTML:'',querySelector:()=>null,querySelectorAll:()=>[]};
 let reply={ok:false,status:503,json:async()=>({ok:false,error:'synthetic unavailable'})};
 const context=createContext({URL,URLSearchParams,console,navigator:{platform:'Win32'},CSS:{escape:String},currentTenantId:()=> 'synthetic-workspace',friendlyBackendError:()=> 'Marketplace unavailable.',session:{token:()=> 'synthetic-native-token'},fetch:async(url,init)=>{requests.push({url,init});return typeof reply==='function'?reply(url,init):reply;},window:{location:{search:'',assign:url=>navigated.push(url)},open:(...args)=>opened.push(args),setTimeout:()=>0},setTimeout:()=>0,clearTimeout(){}});
 const run=code=>runInContext(code,context);run(source);context.root=root;run('mountedRoot=root;');
 Object.defineProperty(root,'innerHTML',{get(){return renders.at(-1)||'';},set(value){renders.push(value);}});
 return{context,root,run,requests,opened,navigated,renders,respond(value){reply=value;}};
}
{
 const f=fixture();f.run('ui.aiSnapshot={artifacts:[{title:"PRIVATE-OLD-ARTIFACT"}]};ui.aiSelectedArtifactId="old";');await f.run('hydrate()');
 check(f.run('ui.snapshot.readOnlyFallback===true'),'503 retains a local catalogue rather than inventing native availability');
 check(f.run('ui.aiSnapshot===null&&ui.aiSelectedArtifactId===""'),'fallback clears only stale in-memory authenticated AI state');
 const html=f.root.innerHTML;
 check(html.includes('Local product catalog')&&html.includes('Availability unverified'),'fallback visibly distinguishes catalogue previews from live availability');
 check(!/live products|Ready to buy|Verified delivery|Protected checkout|Buy &amp; unlock|Buy & unlock|Buy once/u.test(html),'fallback has no live-delivery or checkout promises');
 check(!/review-termina-local|The terminal wall finally|verified purchase|verified review|[45] \/ 5/u.test(html),'fallback never presents bundled reviews as current verified proof');
 check(f.run('allProducts().length')===16&&html.includes('Termina')&&html.includes('BeatForge'),'all existing local product previews stay visible');
 check(f.run('liveProducts().length')===16,'offline catalogue count includes held previews without declaring them live');
 check(f.requests.length===1&&(!f.requests[0].init.method||f.requests[0].init.method==='GET'),'fallback catalogue load performs only its native read');
 check(!f.run('renderLibrary()').includes('Your library is empty')&&f.run('renderLibrary()').includes('Ownership could not be verified'),'unavailable ownership is not a factual empty library');
 const ai=f.run('renderAiHub()');
 check(!/0 owned|Buy once|Open owned app/u.test(ai)&&ai.includes('Ownership unverified'),'AI directory keeps previews without inventing locked/owned counts');
 const sellers=f.run('renderSellers()');
 check(sellers.includes('Listed publishers')&&!/active products|active sellers|Active makers only|[45] \/ 5/u.test(sellers),'offline seller directory reports listed publishers without verified reputation or active stock');
}
{
 const f=fixture();f.run('ui.loading=false;ui.snapshot=localFallbackSnapshot();ui.snapshot.products.push({id:"detail-only",name:"Detail only",status:"available",buyUrl:"https://example.test/product"});');
 await f.run('recordBuy("detail-only")');
 check(f.requests.length===0&&f.navigated.length===0,'stale fallback buy action never starts native checkout or redirects to it');
 check(f.opened.length===1&&f.opened[0][0]==='https://example.test/product'&&f.opened[0][2]==='noopener,noreferrer','fallback keeps a safe explicitly labelled external product-details action');
 check(f.renders.every(html=>!html.includes('Preparing checkout')),'fallback never flashes a checkout-loading claim');
 f.run('ui.snapshot.library=[{product:{id:"detail-only"},entitlement:{status:"active"}}];ui.snapshot.internalAdminUnrestricted=true;');
 check(!f.run('hasActiveProductAccess("detail-only")')&&!f.run('hasInternalAdminProductAccess()'),'fallback cannot reinterpret stale library/admin flags as current access');
 check(!f.run('productCard(ui.snapshot.products.find(p=>p.id==="detail-only"))').includes('In your library'),'fallback card never claims stale account ownership');
 await f.run('recordBuy("missing")');
 check(f.requests.length===0&&f.opened.length===1,'missing fallback product cannot mint a checkout action');
}
{
 const f=fixture();f.run('ui.loading=false;ui.snapshot={products:[{id:"native-ai",name:"Native AI",status:"available",workspaceProductId:"native-ai"}],library:[]};');
 let finish;f.respond(()=>new Promise(resolve=>{finish=resolve;}));const pending=f.run('recordBuy("native-ai")');
 f.run('ui.snapshot=localFallbackSnapshot()');finish({ok:true,status:200,json:async()=>({checkoutUrl:'https://example.test/checkout'})});await pending;
 check(f.navigated.length===0&&f.opened.length===0,'late native checkout reply cannot launch after catalogue availability became unverified');
}
{
 const f=fixture();f.respond({ok:true,status:200,json:async()=>({products:[{id:'native-product',name:'Native item',status:'available',priceLabel:'$10',buyUrl:'https://example.test/item'}],catalog:[],sellers:[],library:[{product:{id:'native-product'},entitlement:{status:'active'}}],submissions:[],canModerate:true})});await f.run('hydrate()');
 check(f.run('!ui.snapshot.readOnlyFallback&&hasActiveProductAccess("native-product")'),'successful native snapshot still controls actual ownership');
 check(f.run('productCard(ui.snapshot.products[0])').includes('Use product'),'native owned-product action remains available');
 check(f.run('renderLibrary()').includes('Owned'),'verified native library and lifecycle remain intact');
 f.run('ui.snapshot.library=[];ui.snapshot.products.push({id:"unavailable",name:"Not available",status:"draft"});');
 f.respond({ok:true,status:200,json:async()=>({checkout:{note:'Native purchase intent recorded',url:'https://example.test/item'}})});await f.run('recordBuy("native-product")');
 check(f.requests.length===2&&f.requests[1].url.endsWith('/native-product/buy')&&f.requests[1].init.method==='POST','available native catalogue still uses its actual existing buy endpoint');
 await f.run('recordBuy("unavailable")');
 check(f.requests.length===2,'stale hidden unavailable-product action cannot create native checkout intent');
}
console.log(JSON.stringify({ok:true,suite:'phantomstore-availability',checks,syntheticOnly:true,providerCalls:0,payments:0}));
