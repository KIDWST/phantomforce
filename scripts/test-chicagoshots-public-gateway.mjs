import fs from 'node:fs';import vm from 'node:vm';import assert from 'node:assert/strict';
const source=fs.readFileSync('ops/admin-live/admin-static-server.mjs','utf8');const fn=source.match(/function shouldProxy\(urlPath\) \{[\s\S]*?\n\}/)[0];const context={};vm.createContext(context);vm.runInContext(fn,context);
for(const route of ['/api/public/chicagoshots/inquiries','/api/public/chicagoshots/website-events','/api/public/chicagoshots/feedback','/api/public/occasionally-odd/inquiries'])assert.equal(context.shouldProxy(route),true);
for(const route of ['/api/public/other','/api/public/occasionally-odd/inquiries/private','/api/public/chicagoshots/inquiries/private','/api/public/chicagoshots/website-events/private','/api/public/chicagoshots/feedback/private','/api/public/chicagoshots/feedback-anything'])assert.equal(context.shouldProxy(route),false);
const website='/api/public/workspace-websites/hot-flash-docs/'+'A'.repeat(43);
for(const action of ['install.js','events'])assert.equal(context.shouldProxy(website+'/'+action),true);
for(const route of [website,website+'/private',website+'/events/extra',website+'/install.js/extra',website.replace('A'.repeat(43),'short')+'/events'])assert.equal(context.shouldProxy(route),false);
console.log('PASS exact public ChicagoShots gateway routes');
