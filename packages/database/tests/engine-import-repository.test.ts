import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { PostgresUnitOfWork, OptimisticConcurrencyError, LeaseOwnershipError } from "../src/postgres-unit-of-work.ts";
import { PostgresRuntimeRepository } from "../src/runtime-repository.ts";
import { PostgresEngineImportRepository, type EngineImportOperation, type EngineResourceBinding } from "../src/engine-import-repository.ts";

const connectionString=process.env.DATABASE_URL;
const enabled=Boolean(connectionString);
let pool:Pool;
let uow:PostgresUnitOfWork;
before(()=>{if(enabled){pool=new Pool({connectionString,max:8});uow=new PostgresUnitOfWork(pool);}});
after(async()=>{if(pool)await pool.end();});
function dbTest(name:string,fn:()=>Promise<void>){test(name,{skip:!enabled},fn);}
function makeOperation(overrides:Partial<EngineImportOperation>={}):EngineImportOperation{
  const now=new Date().toISOString();
  const op:EngineImportOperation={
    id:randomUUID(),projectId:randomUUID(),engineProfileId:randomUUID(),artifactVersionId:randomUUID(),
    representationId:randomUUID(),sourceDigest:"sha256:source",importProfileRef:{id:"sprite-v1"},
    idempotency:{scope:"project:test:cocos",key:randomUUID(),requestDigest:"sha256:request"},
    adapter:{id:"cocos",version:"0.1.0",contractVersion:"1"},
    plan:{hash:"sha256:plan",workspaceSnapshotRef:{revision:"workspace:1"},adapterPlanRef:{id:"plan:1"},
      adapterWorkspaceSnapshotRef:{revision:"target:1"},capabilitySnapshotRef:{revision:"capabilities:1"}},
    approvalRequired:false,approvalRef:null,adapterOperationRef:null,sourceTaskRunId:null,
    createdBy:"test-actor",createdAt:now,startedAt:null,completedAt:null,status:"planned",
    statusReason:null,lockRef:null,retryOfOperationId:null,supersedesOperationId:null,rowVersion:1,
    items:[{id:randomUUID(),targetAssetDbUrl:`db://assets/${randomUUID()}.png`,targetNativePath:null,
      sourceContentRef:{digest:"sha256:source"},sourceDigest:"sha256:source",expectedAssetType:"cc.SpriteFrame",
      plannedAction:"import",status:"planned",adapterOperationRef:null,bindingId:null,
      observedAssetInfoDigest:null,error:null,rowVersion:1}],
    events:[{type:"engine_import.planned",at:now,actorRef:"test-actor"}],
  };
  return {...op,...overrides};
}
function makeBinding(op:EngineImportOperation,overrides:Partial<EngineResourceBinding>={}):EngineResourceBinding{
  return {id:randomUUID(),projectId:op.projectId,engineProfileId:op.engineProfileId,
    artifactVersionId:op.artifactVersionId,representationId:op.representationId,
    assetDbUrl:op.items[0]!.targetAssetDbUrl,nativePath:"assets/sprite.png",nativeSubAssetKey:"$root",
    nativeResource:{uuid:randomUUID(),type:"cc.SpriteFrame"},sourceContentDigest:op.sourceDigest,
    importedContentDigest:op.sourceDigest,metaDigest:"sha256:meta",importProfileRef:op.importProfileRef,
    lifecycleState:"active",integrityState:"valid",createdByOperationId:op.id,
    lastSuccessfulOperationId:op.id,rowVersion:1,...overrides};
}
async function insert(op:EngineImportOperation){await uow.transaction(tx=>new PostgresEngineImportRepository(tx).insert(op));}

dbTest("persists and reloads operation, items and append-only events",async()=>{
  const op=makeOperation();await insert(op);
  const loaded=await uow.transaction(tx=>new PostgresEngineImportRepository(tx).findById(op.id),{readOnly:true});
  assert.deepEqual(loaded?.idempotency,op.idempotency);
  assert.equal(loaded?.items[0]?.targetAssetDbUrl,op.items[0]?.targetAssetDbUrl);
  assert.equal(loaded?.events.length,1);
  const item = loaded!.items[0]!;
  item.status = "conflict"; item.rowVersion++;
  await uow.transaction(tx=>new PostgresEngineImportRepository(tx).saveItems([item]));
  const afterItemSave = await uow.transaction(tx=>new PostgresEngineImportRepository(tx).findById(op.id));
  assert.equal(afterItemSave?.items[0]?.status,"conflict");
});
dbTest("database uniqueness is the final idempotency arbiter",async()=>{
  const op=makeOperation();const duplicate=makeOperation({idempotency:op.idempotency});
  const results=await Promise.allSettled([insert(op),insert(duplicate)]);
  assert.equal(results.filter(x=>x.status==="fulfilled").length,1);
  assert.equal(results.filter(x=>x.status==="rejected").length,1);
});
dbTest("optimistic row version rejects a stale operation writer",async()=>{
  const op=makeOperation();await insert(op);
  const first=await uow.transaction(tx=>new PostgresEngineImportRepository(tx).findById(op.id));
  const stale=await uow.transaction(tx=>new PostgresEngineImportRepository(tx).findById(op.id));
  assert.ok(first&&stale);
  first.status="awaiting_approval";first.rowVersion++;
  first.events.push({type:"engine_import.awaiting_approval",at:new Date().toISOString(),actorRef:"test-actor"});
  await uow.transaction(tx=>new PostgresEngineImportRepository(tx).save(first));
  stale.status="applying";stale.rowVersion++;
  stale.events.push({type:"engine_import.applying",at:new Date().toISOString(),actorRef:"test-actor"});
  await assert.rejects(()=>uow.transaction(tx=>new PostgresEngineImportRepository(tx).save(stale)),OptimisticConcurrencyError);
});
dbTest("fencing token rejects a stale worker from writing aggregate state",async()=>{
  const op=makeOperation();await insert(op);
  const resourceKey="test:operation:"+op.id;
  const first=await uow.transaction(tx=>new PostgresRuntimeRepository(tx).claimResourceLease({
    resourceKey,ownerId:"worker-a",operationId:op.id,leaseSeconds:60
  }));
  assert.ok(first);
  await uow.transaction(tx=>tx.query(
    "UPDATE resource_leases SET lease_until=clock_timestamp()-interval '1 second' WHERE resource_key=$1",[resourceKey]));
  const second=await uow.transaction(tx=>new PostgresRuntimeRepository(tx).claimResourceLease({
    resourceKey,ownerId:"worker-b",operationId:op.id,leaseSeconds:60
  }));
  assert.ok(second);
  const changed=await uow.transaction(tx=>new PostgresEngineImportRepository(tx).findById(op.id));
  assert.ok(changed);
  changed.status="applying";changed.rowVersion++;
  changed.events.push({type:"engine_import.applying",at:new Date().toISOString(),actorRef:"worker-b"});
  await assert.rejects(()=>uow.transaction(tx=>new PostgresEngineImportRepository(tx).saveWithLease(changed,{
    resourceKey,ownerId:"worker-a",fencingToken:first.fencingToken
  })),LeaseOwnershipError);
  await uow.transaction(tx=>new PostgresEngineImportRepository(tx).saveWithLease(changed,{
    resourceKey,ownerId:"worker-b",fencingToken:second.fencingToken
  }));
});

dbTest("binding identity allows history but only one active owner",async()=>{
  const op=makeOperation();await insert(op);
  const first = makeBinding(op);
  await uow.transaction(tx=>new PostgresEngineImportRepository(tx).insertBindings([first]));
  const loaded = await uow.transaction(tx=>new PostgresEngineImportRepository(tx).findBindingById(first.id));
  assert.equal(loaded?.assetDbUrl,first.assetDbUrl);
  loaded!.lifecycleState = "superseded"; loaded!.rowVersion++;
  await uow.transaction(tx=>new PostgresEngineImportRepository(tx).saveBinding(loaded!));
  assert.equal(await uow.transaction(tx=>new PostgresEngineImportRepository(tx).findActiveBindingByIdentity({
    projectId:op.projectId,engineProfileId:op.engineProfileId,assetDbUrl:first.assetDbUrl
  })),null);
  await uow.transaction(tx=>new PostgresEngineImportRepository(tx).insertBindings([
    makeBinding(op,{id:randomUUID(),lifecycleState:"superseded"})]));
  const activeReplacement = makeBinding(op,{id:randomUUID()});
  await uow.transaction(tx=>new PostgresEngineImportRepository(tx).insertBindings([activeReplacement]));
  assert.equal((await uow.transaction(tx=>new PostgresEngineImportRepository(tx).findActiveBindingByIdentity({
    projectId:op.projectId,engineProfileId:op.engineProfileId,assetDbUrl:activeReplacement.assetDbUrl
  })))?.id,activeReplacement.id);
  await assert.rejects(()=>uow.transaction(tx=>new PostgresEngineImportRepository(tx).insertBindings([
    makeBinding(op,{id:randomUUID()})])),/Unique constraint conflict/);
});
dbTest("unit of work rolls back all writes when callback fails",async()=>{
  const op=makeOperation();
  await assert.rejects(()=>uow.transaction(async tx=>{
    await new PostgresEngineImportRepository(tx).insert(op);
    throw new Error("injected failure");
  }),/injected failure/);
  const found=await uow.transaction(tx=>new PostgresEngineImportRepository(tx).findById(op.id),{readOnly:true});
  assert.equal(found,null);
});
