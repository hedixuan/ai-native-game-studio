import test from "node:test";
import assert from "node:assert/strict";
import {BINDING_INTEGRITY,OPERATION_STATUS,createEngineResourceBinding,createImportOperation,
  engineResourceIdentityKey,summarizeImportItems,transitionImportItem,transitionOperation} from "../src/domain.mjs";
import {assertPorts} from "../src/ports.mjs";
import {EngineImportDomainService} from "../src/service.mjs";

const input=overrides=>({id:"op-1",projectId:"project-1",engineProfileId:"cocos-4",artifactVersionId:"av-1",
  representationId:"rep-1",sourceDigest:"sha256:abc",importProfileRef:"profile:sprite-v1",
  idempotencyScope:"project-1:cocos-4",idempotencyKey:"key-1",requestDigest:"request-digest",createdBy:"user-1",
  adapterId:"cocos-adapter",adapterVersion:"0.1.0",contractVersion:"0.1",planHash:"plan-hash",
  workspaceSnapshotRef:"workspace:1",items:[{id:"item-1",targetAssetDbUrl:"db://assets/sprite.png",
    sourceContentRef:"content:1",sourceDigest:"sha256:abc",expectedAssetType:"cc.SpriteFrame"}],...overrides});

test("creates operation and item snapshots",()=>{const op=createImportOperation(input());assert.equal(op.status,"planned");assert.equal(op.items[0].status,"planned");assert.equal(op.rowVersion,1);});
test("rejects illegal transitions",()=>{const op=createImportOperation(input());assert.throws(()=>transitionOperation(op,"succeeded"),/Illegal/);assert.throws(()=>transitionImportItem(op.items[0],"imported"),/Illegal/);});
test("records transition events and terminal timestamps",()=>{let op=createImportOperation(input());op=transitionOperation(op,"applying",{at:"2026-12-25T10:00:00Z"});op=transitionOperation(op,"reconciling");op=transitionOperation(op,"succeeded");assert.equal(op.startedAt,"2026-12-25T10:00:00Z");assert.ok(op.completedAt);assert.equal(op.events.length,4);});
test("summarizes item facts without treating unknown as failure",()=>{const i=status=>({status});assert.equal(summarizeImportItems([i("imported"),i("reused")]),"succeeded");assert.equal(summarizeImportItems([i("imported"),i("failed")]),"partially_succeeded");assert.equal(summarizeImportItems([i("unknown"),i("imported")]),"unknown");assert.equal(summarizeImportItems([i("failed"),i("conflict")]),"failed");});
test("binding identity is scoped to project and engine profile",()=>{const b=createEngineResourceBinding({id:"b1",projectId:"p",engineProfileId:"e",artifactVersionId:"av",representationId:"rep",assetDbUrl:"db://a",nativeResource:{uuid:"u"},sourceContentDigest:"sha256:x",importProfileRef:"profile:v1",createdByOperationId:"op"});assert.equal(b.integrityState,BINDING_INTEGRITY.UNVERIFIED);assert.match(engineResourceIdentityKey({projectId:"p",engineProfileId:"e",assetDbUrl:"db://a",nativeSubAssetKey:"sf:1"}),/^p\|e\|db%3A%2F%2Fa\|sf%3A1$/);});

const methodPorts={
 adapter:["describeCapabilities","preview","apply","reconcile"],operationRepository:["findById","findByIdempotency","save"],
 itemRepository:["saveMany"],bindingRepository:["saveMany"],unitOfWork:["transaction"],workspaceRevision:["capture"],
 lockManager:["acquire","release"],authorization:["verify"],evidence:["append"],outbox:["append"]};
test("checks all required ports",()=>{const p=Object.fromEntries(Object.entries(methodPorts).map(([k,ms])=>[k,Object.fromEntries(ms.map(m=>[m,async()=>{}]))]));assert.equal(assertPorts(p),p);assert.throws(()=>assertPorts({}),/Missing port/);});

function harness({revision="workspace:1",existing=null,reconcileResult=null}={}){
 let saved=existing;const events=[],releases=[];
 const ports={
  adapter:{describeCapabilities:async()=>({adapterId:"cocos-adapter",adapterVersion:"0.1.0",contractVersion:"0.1"}),
   preview:async()=>({planHash:"plan-hash",workspaceSnapshotRef:"workspace:1",items:[{action:"import"}]}),
   apply:async()=>({operationRef:"native-op-1"}),
   reconcile:async()=>reconcileResult??{items:[{itemId:"item-1",status:"imported",assetInfoDigest:"sha256:info",
    binding:{id:"binding-1",assetDbUrl:"db://assets/sprite.png",nativeResource:{assetUuid:"uuid-1"},metaDigest:"sha256:meta"}}]}},
  operationRepository:{findById:async id=>saved?.id===id?saved:null,findByIdempotency:async()=>existing,
   save:async value=>{saved=structuredClone(value);}},
  itemRepository:{saveMany:async()=>{}},bindingRepository:{saveMany:async xs=>events.push(["bindings",xs.length])},
  unitOfWork:{transaction:async fn=>fn()},workspaceRevision:{capture:async()=>({snapshotRef:revision})},
  lockManager:{acquire:async()=>({lockRef:"lock-1"}),release:async x=>releases.push(x)},
  authorization:{verify:async()=>({valid:true})},evidence:{append:async x=>events.push(["evidence",x.type])},
  outbox:{append:async x=>events.push(["outbox",x.type])}};
 return {service:new EngineImportDomainService(ports),events,releases,get saved(){return saved;}};
}
test("prepare returns existing idempotent operation and rejects digest conflict",async()=>{const h=harness();const c=input();const a=await h.service.prepare(c);const b=await h.service.prepare(c);assert.equal(a.id,b.id);const h2=harness({existing:a});await assert.rejects(()=>h2.service.prepare({...c,requestDigest:"different"}),{code:"idempotency_conflict"});});
test("stale workspace revision expires plan before external apply",async()=>{const h=harness({revision:"workspace:changed"});const p=await h.service.prepare(input());const r=await h.service.apply({operationId:p.id,actorRef:"user-1"});assert.equal(r.status,OPERATION_STATUS.EXPIRED);assert.equal(h.releases.length,1);});
test("apply reconciles successful import, persists binding, evidence and outbox",async()=>{const h=harness();const p=await h.service.prepare(input());const r=await h.service.apply({operationId:p.id,actorRef:"user-1"});assert.equal(r.status,OPERATION_STATUS.SUCCEEDED);assert.equal(r.items[0].bindingId,"binding-1");assert.equal(h.releases.length,1);assert.ok(h.events.some(x=>x[0]==="bindings"));assert.ok(h.events.some(x=>x[0]==="evidence"));});
