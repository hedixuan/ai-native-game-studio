import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,mkdir,readFile,rm,writeFile} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {CocosEngineImportAdapter,sha256} from "../src/cocos-adapter.mjs";
import {StreamableMcpClient} from "../src/mcp-client.mjs";

const bytes=Buffer.from("fixture-png");
const tools=[
{name:"assets-import-asset",inputSchema:{properties:{source:{},target:{},options:{}},required:["source","target"]}},
{name:"assets-refresh",inputSchema:{properties:{dir:{}},required:["dir"]}},
{name:"assets-query-asset-info",inputSchema:{properties:{path:{}},required:["path"]}},
{name:"assets-query-asset-meta",inputSchema:{properties:{path:{}},required:["path"]}}
];
async function setup(t,{failQueryOnce=false,noImport=false}={}){
 const root=await mkdtemp(path.join(os.tmpdir(),"studio-cocos-")),projectRoot=path.join(root,"project"),stagingRoot=path.join(root,"staging");
 await mkdir(path.join(projectRoot,"assets"),{recursive:true});await mkdir(stagingRoot,{recursive:true});
 const stagedFile=path.join(stagingRoot,"tree.png");await writeFile(stagedFile,bytes);
 let fail=failQueryOnce?1:0;const calls=[];
 const mcp={initialized:false,protocolVersion:"2025-03-26",sessionId:"fixture",
  async initialize(){this.initialized=true;},async listTools(){return noImport?tools.filter(x=>x.name!=="assets-import-asset"):tools;},
  async callTool(name,args){calls.push({name,args});
   if(name==="assets-import-asset"){await mkdir(path.dirname(args.target),{recursive:true});await writeFile(args.target,await readFile(args.source));await writeFile(args.target+".meta",'{"uuid":"parent"}');return {ok:true};}
   if(name==="assets-refresh")return {ok:true};
   if(name==="assets-query-asset-info"){if(fail){fail--;throw Object.assign(new Error("lost response"),{code:"transport_timeout"});}
    return {uuid:"parent",url:"db://assets/trees/tree.png",importer:"image",subAssets:[{uuid:"frame",type:"cc.SpriteFrame"},{uuid:"texture",type:"cc.Texture2D"}]};}
   if(name==="assets-query-asset-meta")return {uuid:"parent"};
   throw new Error("unexpected tool "+name);
  }};
 const adapter=new CocosEngineImportAdapter({projectRoot,stagingRoot,projectRef:"project:test",
  engineTarget:{engineId:"COCOS",engineVersion:"4.0.0-beta.0",platform:"web-desktop"},mcp});
 const descriptor=await adapter.discover();t.after(()=>rm(root,{recursive:true,force:true}));
 return {adapter,descriptor,stagedFile,projectRoot,calls};
}
const request={contractVersion:"0.1",requestId:"req-1",idempotencyKey:"idem-1",projectRef:"project:test",
 engineTarget:{engineId:"COCOS",engineVersion:"4.0.0-beta.0",platform:"web-desktop"},
 artifactVersionRefs:["artifact-version:tree-v1"],importProfile:{profileRef:"sprite",profileVersion:"1.0.0"},updatePolicy:"create_only"};
const approval=p=>({actorRef:"user:reviewer",authorizationRef:"grant:1",approvedPlanHash:p.planHash});
const plan=(adapter,file)=>adapter.planImport({request,artifacts:[{artifactVersionRef:request.artifactVersionRefs[0],
 representationRef:"representation:png",stagedFile:file,sha256:sha256(bytes),targetRelativePath:"trees/tree.png"}]});

test("S-01 discovers actual tools and reports native capabilities",async t=>{
 const {descriptor}=await setup(t);assert.equal(descriptor.kind,"engine-import");
 assert.equal(descriptor.extensions.nativeCapabilities.importAsset,"available");
 assert.equal(descriptor.capabilities.cancellation,"unsupported");
});
test("S-02/S-03/S-04 Preview is read-only; Apply creates SpriteFrame Binding",async t=>{
 const {adapter,stagedFile,projectRoot}=await setup(t),p=await plan(adapter,stagedFile);
 assert.equal(await readFile(path.join(projectRoot,"assets/trees/tree.png")).catch(()=>null),null);
 const op=await adapter.apply({planRef:p.planRef,approval:approval(p)});
 assert.equal(op.status,"completed");assert.equal(op.results[0].binding.parentUuid,"parent");
 assert.equal(op.results[0].binding.spriteFrameUuid,"frame");
 assert.equal(op.results[0].binding.artifactVersionRef,"artifact-version:tree-v1");
});
test("S-05 conflict is visible and does not overwrite without replace authorization",async t=>{
 const {adapter,stagedFile,projectRoot}=await setup(t),target=path.join(projectRoot,"assets/trees/tree.png");
 await mkdir(path.dirname(target),{recursive:true});await writeFile(target,"existing");
 const p=await plan(adapter,stagedFile),op=await adapter.apply({planRef:p.planRef,approval:approval(p)});
 assert.equal(op.status,"partially_completed");assert.equal(op.results[0].status,"conflict");
 assert.equal(await readFile(target,"utf8"),"existing");
});
test("S-06 stale Preview is rejected after workspace change",async t=>{
 const {adapter,stagedFile,projectRoot}=await setup(t),p=await plan(adapter,stagedFile);
 await mkdir(path.join(projectRoot,"assets/trees"),{recursive:true});await writeFile(path.join(projectRoot,"assets/trees/tree.png"),"changed");
 await assert.rejects(()=>adapter.apply({planRef:p.planRef,approval:approval(p)}),e=>e.code==="stale_plan");
});
test("S-07 unknown import is reconciled without resubmission",async t=>{
 const {adapter,stagedFile,calls}=await setup(t,{failQueryOnce:true}),p=await plan(adapter,stagedFile);
 const op=await adapter.apply({planRef:p.planRef,approval:approval(p)});assert.equal(op.status,"unknown");
 const before=calls.filter(x=>x.name==="assets-import-asset").length;
 const fixed=await adapter.reconcile(op.operationRef);
 assert.equal(fixed.status,"completed");assert.equal(fixed.results[0].status,"reconciled");
 assert.equal(calls.filter(x=>x.name==="assets-import-asset").length,before);
});
test("S-07 repeated Apply is idempotent",async t=>{
 const {adapter,stagedFile,calls}=await setup(t),p=await plan(adapter,stagedFile),grant=approval(p);
 const a=await adapter.apply({planRef:p.planRef,approval:grant}),count=calls.filter(x=>x.name==="assets-import-asset").length;
 const b=await adapter.apply({planRef:p.planRef,approval:grant});
 assert.equal(a.operationRef,b.operationRef);assert.equal(calls.filter(x=>x.name==="assets-import-asset").length,count);
});
test("S-02 fallback uses AssetDB refresh when import tool is absent",async t=>{
 const {adapter,stagedFile,calls,descriptor}=await setup(t,{noImport:true});
 assert.equal(descriptor.extensions.nativeCapabilities.importAsset,"unavailable");
 const p=await plan(adapter,stagedFile),op=await adapter.apply({planRef:p.planRef,approval:approval(p)});
 assert.equal(op.status,"completed");assert.ok(calls.some(x=>x.name==="assets-refresh"));
});
test("rejects staged content outside Staging Root",async t=>{
 const {adapter,projectRoot}=await setup(t),outside=path.join(projectRoot,"outside.png");await writeFile(outside,bytes);
 await assert.rejects(()=>plan(adapter,outside),e=>e.code==="path_forbidden");
});
test("MCP client initializes a session and lists tools",async()=>{
 const seen=[],client=new StreamableMcpClient({endpoint:"http://127.0.0.1:9527/mcp",fetchImpl:async(_url,opts)=>{
  const msg=JSON.parse(opts.body),headers=new Headers({"content-type":"application/json","mcp-session-id":"sid"});seen.push(msg.method);
  if(msg.method==="initialize")return new Response(JSON.stringify({jsonrpc:"2.0",id:msg.id,result:{protocolVersion:"2025-03-26"}}),{status:200,headers});
  if(msg.method==="notifications/initialized")return new Response(null,{status:202,headers});
  return new Response(JSON.stringify({jsonrpc:"2.0",id:msg.id,result:{tools:[]}}),{status:200,headers});
 }});
 await client.initialize();assert.deepEqual(await client.listTools(),[]);
 assert.deepEqual(seen,["initialize","notifications/initialized","tools/list"]);assert.equal(client.sessionId,"sid");
});

test("rejects symlinked target directories that escape the Cocos assets root",async t=>{
 const {adapter,stagedFile,projectRoot}=await setup(t);
 const outside=path.join(projectRoot,"outside");await mkdir(outside,{recursive:true});
 await mkdir(path.join(projectRoot,"assets/trees"),{recursive:true});
 const {symlink}=await import("node:fs/promises");
 await symlink(outside,path.join(projectRoot,"assets/trees/linked"));
 const requestCopy={...request,artifactVersionRefs:["artifact-version:tree-v1"]};
 await assert.rejects(()=>adapter.planImport({request:requestCopy,artifacts:[{artifactVersionRef:"artifact-version:tree-v1",
  stagedFile,sha256:sha256(bytes),targetRelativePath:"trees/linked/tree.png"}]}),e=>e.code==="path_forbidden");
});
test("rejects an Engine Target that differs from the connected project profile",async t=>{
 const {adapter,stagedFile}=await setup(t);
 const requestCopy={...request,engineTarget:{...request.engineTarget,engineVersion:"4.0.0-beta.1"}};
 await assert.rejects(()=>adapter.planImport({request:requestCopy,artifacts:[{artifactVersionRef:"artifact-version:tree-v1",
  stagedFile,sha256:sha256(bytes),targetRelativePath:"trees/tree.png"}]}),e=>e.code==="engine_target_mismatch");
});
