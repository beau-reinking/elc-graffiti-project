import test from 'node:test';import assert from 'node:assert/strict';
import {readFile,mkdtemp,writeFile,mkdir}from'node:fs/promises';import os from'node:os';import path from'node:path';
import {writeWorkspaceRoutes}from'../scripts/routes.mjs';
import {createStaticServer}from'../scripts/preview.mjs';import {configuration,isActorDID}from'../scripts/config.mjs';
import {validateSource,validateProbe,validateOutput,exportArguments,INPUT_LIMIT,OUTPUT_LIMIT}from'../GTGraffitiLauncher/workspace/src/media/contract.js';
import {diagnosticSummary,browserSupport}from'../GTGraffitiLauncher/workspace/src/diagnostics.js';
test('interval validation accepts exactly sixty seconds and rejects invalid selections',()=>{validateSource({size:100},5,65);for(const [a,b]of [[-1,2],[2,2],[2,1],[0,61],[NaN,3],[0,Infinity]])assert.throws(()=>validateSource({size:100},a,b));});
test('source limits and stream validation',()=>{assert.throws(()=>validateSource({size:INPUT_LIMIT+1},0,1));assert.throws(()=>validateSource({size:0},0,1));validateProbe({format:{duration:300},streams:[{codec_type:'video'}]},240,300);assert.throws(()=>validateProbe({format:{duration:301},streams:[{codec_type:'audio'}]},0,1));assert.throws(()=>validateProbe({format:{duration:30},streams:[{codec_type:'audio'}]},0,31));assert.throws(()=>validateProbe({format:{},streams:[]},0,1));});
test('output validation enforces actual duration and byte limits',()=>{validateOutput({duration:60,size:OUTPUT_LIMIT,mediaType:'video/mp4'});for(const value of [{duration:60.001,size:1,mediaType:'video/mp4'},{duration:0,size:1,mediaType:'audio/mp4'},{duration:1,size:OUTPUT_LIMIT+1,mediaType:'audio/mp4'},{duration:1,size:1,mediaType:'video/webm'}])assert.throws(()=>validateOutput(value));});
test('encoder argument arrays retain requested interval in both resolutions',()=>{for(const height of [720,480]){const args=exportArguments({start:20,end:80,video:true,height});assert.equal(args[args.indexOf('-ss')+1],'20');assert.equal(args[args.indexOf('-t')+1],'60');assert.ok(args.includes('libx264'));assert.ok(args.includes('-map_metadata'));assert.ok(!args.join(' ').includes('http'));}});
test('diagnostics exclude supplied identifiers and arbitrary error messages',()=>{const result=diagnosticSummary({version:'1.1.0',web:true,stage:'private:object',code:'https://private',userAgent:'Mozilla/5.0 (Windows NT 10.0) Chrome/130.0.0 actor:secret'});assert.ok(result.includes('Chrome'));assert.ok(!result.includes('private'));assert.ok(!result.includes('secret'));});
test('preview is explicitly labeled and launch requires moderated event publishing',async()=>{assert.equal((await configuration('preview')).preview,true);const before=process.env.GT_RELEASE_CONFIG;process.env.GT_RELEASE_CONFIG=await readFile(new URL('../release.config.example.json',import.meta.url),'utf8');const config=await configuration('staging');if(before===undefined)delete process.env.GT_RELEASE_CONFIG;else process.env.GT_RELEASE_CONFIG=before;assert.equal(config.eventPublishing,'moderator-approved-submissions');assert.equal(config.venues.length,0);});
test('static routes preserve aliases and queries while missing scripts remain 404',async()=>{const dir=await mkdtemp(path.join(os.tmpdir(),'gt-static-'));await writeFile(path.join(dir,'index.html'),'workspace');await writeFile(path.join(dir,'_headers'),"/*\n  Content-Security-Policy: default-src 'self'; connect-src 'self' blob: https:\n");await mkdir(path.join(dir,'apps/yudo'),{recursive:true});await writeFile(path.join(dir,'apps/yudo/index.html'),'app');await writeWorkspaceRoutes(dir);const server=createStaticServer(dir);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));try{const base=`http://127.0.0.1:${server.address().port}`;assert.match((await fetch(base)).headers.get('content-security-policy'),/connect-src 'self' blob:/);for(const route of ['/','/yudo/','/sylt/','/ourscene/'])assert.equal(await(await fetch(base+route)).text(),'workspace');for(const route of ['/encore/','/jive','/jive/']){const alias=await fetch(base+route+'?excerpt=abc',{redirect:'manual'});assert.equal(alias.headers.get('location'),'/sylt/?excerpt=abc');}assert.equal(await(await fetch(base+'/apps/yudo/')).text(),'app');assert.equal((await fetch(base+'/assets/missing.js')).status,404);assert.equal((await fetch(base+'/api/clips',{method:'POST'})).status,405);}finally{await new Promise(resolve=>server.close(resolve));}});
test('published legal pages disclose research, limits, contact and adult audience',async()=>{for(const name of ['privacy','agreement']){const content=await readFile(new URL(`../GTGraffitiLauncher/workspace/public/legal/${name}.html`,import.meta.url),'utf8');assert.match(content,/breinking3@gatech.edu/);assert.match(content,/18/);assert.match(content,/research/i);}});

test('release configuration rejects missing reviewer and approval policy',async()=>{const before=process.env.GT_RELEASE_CONFIG;process.env.GT_RELEASE_CONFIG='{}';try{await assert.rejects(configuration('production'),/moderatorActor/);}finally{if(before===undefined)delete process.env.GT_RELEASE_CONFIG;else process.env.GT_RELEASE_CONFIG=before;}});

test('support notice separates supported desktop browsers from Chromium variants and mobile',()=>{
 assert.equal(browserSupport('Mozilla/5.0 (Macintosh) Chrome/156.0.0 Safari/537.36').supported,true);
 assert.equal(browserSupport('Mozilla/5.0 (Windows NT 10.0) Firefox/158.0').supported,true);
 for(const agent of ['Mozilla/5.0 (Windows NT 10.0) Chrome/156.0 Edg/156.0','Mozilla/5.0 (Macintosh) Chrome/156.0 OPR/130.0','Mozilla/5.0 (Macintosh) Version/26.0 Safari/605.1','Mozilla/5.0 (Linux; Android 16) Chrome/156.0 Mobile','Mozilla/5.0 (X11; Linux) Chrome/156.0'])assert.equal(browserSupport(agent).supported,false);
 assert.equal(browserSupport('Mozilla/5.0 (Windows NT 10.0) Chrome/156.0 Edg/156.0').family,'Other');
});

test('release actor validation accepts canonical DIDs and rejects website handles',()=>{for(const actor of ['did:plc:aaaaaaaaaaaaaaaaaaaaaaaa','did:web:venue.example','did:web:venue.example:account'])assert.equal(isActorDID(actor),true);for(const actor of ['https://venue.example','venue.graffiti.actor','did:local:test','did:plc:short',null])assert.equal(isActorDID(actor),false);});

test('preview revalidates HTML and serves real worker JavaScript with no HTML fallback',async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'thistake-worker-preview-'));
 await mkdir(path.join(dir,'assets'));await writeFile(path.join(dir,'index.html'),'<h1>Preview</h1>');
 await writeFile(path.join(dir,'assets/probe.js'),'self.postMessage({ready:true});');
 const server=createStaticServer(dir);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const base=`http://127.0.0.1:${server.address().port}`;
 try{
  const page=await fetch(base);assert.equal(page.headers.get('cache-control'),'no-cache');
  const worker=await fetch(base+'/assets/probe.js');assert.equal(worker.status,200);assert.match(worker.headers.get('content-type'),/javascript/);assert.match(await worker.text(),/postMessage/);
  const missing=await fetch(base+'/assets/old-probe.js');assert.equal(missing.status,404);assert.doesNotMatch(missing.headers.get('content-type'),/html/);
 }finally{await new Promise(resolve=>server.close(resolve));}
 await assert.rejects(fetch(base+'/assets/probe.js'));
});
