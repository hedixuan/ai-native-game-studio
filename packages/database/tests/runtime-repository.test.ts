import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { PostgresUnitOfWork } from "../src/postgres-unit-of-work.ts";
import { PostgresRuntimeRepository } from "../src/runtime-repository.ts";

const connectionString=process.env.DATABASE_URL;
const enabled=Boolean(connectionString);
let pool:Pool;
let uow:PostgresUnitOfWork;
before(()=>{if(enabled){pool=new Pool({connectionString,max:12});uow=new PostgresUnitOfWork(pool);}});
after(async()=>{if(pool)await pool.end();});
function dbTest(name:string,fn:()=>Promise<void>){test(name,{skip:!enabled},fn);}

dbTest("resource lease is exclusive under concurrent claims",async()=>{
  const resourceKey="test:resource:"+randomUUID();
  const results=await Promise.all(Array.from({length:8},(_,i)=>
    uow.transaction(tx=>new PostgresRuntimeRepository(tx).claimResourceLease({
      resourceKey,ownerId:"worker-"+i,leaseSeconds:60
    }))));
  const winners=results.filter(Boolean);
  assert.equal(winners.length,1);
  assert.equal(winners[0]?.fencingToken,1);
});

dbTest("expired lease increments fencing token and rejects stale owner",async()=>{
  const resourceKey="test:resource:"+randomUUID();
  const repoClaim=(ownerId:string)=>uow.transaction(tx=>
    new PostgresRuntimeRepository(tx).claimResourceLease({resourceKey,ownerId,leaseSeconds:60}));
  const first=await repoClaim("worker-a");
  assert.ok(first);
  await uow.transaction(tx=>tx.query(
    "UPDATE resource_leases SET lease_until=now()-interval '1 second' WHERE resource_key=$1",[resourceKey]));
  const second=await repoClaim("worker-b");
  assert.ok(second);
  assert.equal(second.fencingToken,first.fencingToken+1);
  const staleRenew=await uow.transaction(tx=>new PostgresRuntimeRepository(tx).renewResourceLease({
    resourceKey,ownerId:"worker-a",fencingToken:first.fencingToken,leaseSeconds:60
  }));
  assert.equal(staleRenew,false);
  const staleRelease=await uow.transaction(tx=>new PostgresRuntimeRepository(tx).releaseResourceLease({
    resourceKey,ownerId:"worker-a",fencingToken:first.fencingToken
  }));
  assert.equal(staleRelease,false);
  assert.equal(await uow.transaction(tx=>new PostgresRuntimeRepository(tx).isResourceLeaseCurrent({
    resourceKey,ownerId:"worker-b",fencingToken:second.fencingToken
  })),true);
});

dbTest("outbox SKIP LOCKED claims messages once across concurrent workers",async()=>{
  const projectId=randomUUID();
  const ids=Array.from({length:6},()=>randomUUID());
  await uow.transaction(async tx=>{
    for(let i=0;i<ids.length;i++)await tx.query(`INSERT INTO outbox_messages(
      id,project_id,aggregate_type,aggregate_id,aggregate_version,message_type,payload
    ) VALUES($1,$2,'test.aggregate',$3,1,'test.created',$4::jsonb)`,
    [ids[i],projectId,randomUUID(),JSON.stringify({index:i})]);
  });
  const [a,b]=await Promise.all([
    uow.transaction(tx=>new PostgresRuntimeRepository(tx).claimOutboxMessages({ownerId:"outbox-a",limit:3,leaseSeconds:60,projectId})),
    uow.transaction(tx=>new PostgresRuntimeRepository(tx).claimOutboxMessages({ownerId:"outbox-b",limit:3,leaseSeconds:60,projectId})),
  ]);
  const claimed=[...a,...b];
  assert.equal(claimed.length,6);
  assert.equal(new Set(claimed.map(x=>x.id)).size,6);
  assert.deepEqual(new Set(claimed.map(x=>x.id)),new Set(ids));
});

dbTest("outbox ack is fenced and inbox deduplicates delivery",async()=>{
  const projectId=randomUUID();
  const messageId=randomUUID();
  await uow.transaction(tx=>tx.query(`INSERT INTO outbox_messages(
    id,project_id,aggregate_type,aggregate_id,aggregate_version,message_type,payload
  ) VALUES($1,$2,'test.aggregate',$3,1,'test.created','{}'::jsonb)`,[messageId,projectId,randomUUID()]));
  const inserted=await uow.transaction(tx=>tx.query(
    "SELECT id,project_id,status,available_at FROM outbox_messages WHERE id=$1",[messageId]));
  assert.equal(inserted.rows[0]?.project_id,projectId);
  const claimed=await uow.transaction(tx=>new PostgresRuntimeRepository(tx).claimOutboxMessages({
    ownerId:"worker-a",limit:100,leaseSeconds:60,projectId
  }));
  const message=claimed.find(x=>x.id===messageId);
  assert.ok(message);
  assert.equal(await uow.transaction(tx=>new PostgresRuntimeRepository(tx).acknowledgeOutboxMessage({
    messageId,ownerId:"worker-b",fencingToken:message.fencingToken
  })),false);
  assert.equal(await uow.transaction(tx=>new PostgresRuntimeRepository(tx).acknowledgeOutboxMessage({
    messageId,ownerId:"worker-a",fencingToken:message.fencingToken
  })),true);
  assert.equal(await uow.transaction(tx=>new PostgresRuntimeRepository(tx).recordInboxMessage({
    consumerName:"test-consumer",messageId,resultDigest:"sha256:result"
  })),true);
  assert.equal(await uow.transaction(tx=>new PostgresRuntimeRepository(tx).recordInboxMessage({
    consumerName:"test-consumer",messageId,resultDigest:"sha256:result"
  })),false);
});


dbTest("outbox preserves per-aggregate order across batches",async()=>{
  const projectId=randomUUID();
  const aggregateId=randomUUID();
  const firstId=randomUUID();
  const secondId=randomUUID();
  await uow.transaction(async tx=>{
    await tx.query(`INSERT INTO outbox_messages(
      id,project_id,aggregate_type,aggregate_id,aggregate_version,message_type,payload
    ) VALUES($1,$2,'ordered.aggregate',$3,1,'aggregate.first','{}'::jsonb)`,
    [firstId,projectId,aggregateId]);
    await tx.query(`INSERT INTO outbox_messages(
      id,project_id,aggregate_type,aggregate_id,aggregate_version,message_type,payload
    ) VALUES($1,$2,'ordered.aggregate',$3,2,'aggregate.second','{}'::jsonb)`,
    [secondId,projectId,aggregateId]);
  });
  const repoClaim=(ownerId:string)=>uow.transaction(tx=>
    new PostgresRuntimeRepository(tx).claimOutboxMessages({
      ownerId,limit:10,leaseSeconds:60,projectId
    }));
  const firstBatch=await repoClaim("ordered-worker-a");
  assert.deepEqual(firstBatch.map(item=>item.id),[firstId]);
  assert.equal(await uow.transaction(tx=>new PostgresRuntimeRepository(tx).acknowledgeOutboxMessage({
    messageId:firstId,ownerId:"ordered-worker-a",fencingToken:firstBatch[0]!.fencingToken
  })),true);
  const secondBatch=await repoClaim("ordered-worker-b");
  assert.deepEqual(secondBatch.map(item=>item.id),[secondId]);
});


dbTest("outbox lease renewal is fenced and cannot revive an expired lease",async()=>{
  const projectId=randomUUID();
  const messageId=randomUUID();
  await uow.transaction(tx=>tx.query(`INSERT INTO outbox_messages(
    id,project_id,aggregate_type,aggregate_id,aggregate_version,message_type,payload
  ) VALUES($1,$2,'lease.aggregate',$3,1,'lease.test','{}'::jsonb)`,[messageId,projectId,randomUUID()]));
  const [message]=await uow.transaction(tx=>new PostgresRuntimeRepository(tx).claimOutboxMessages({
    ownerId:"lease-worker",limit:1,leaseSeconds:60,projectId
  }));
  assert.ok(message);
  assert.equal(await uow.transaction(tx=>new PostgresRuntimeRepository(tx).renewOutboxMessage({
    messageId,ownerId:"wrong-worker",fencingToken:message.fencingToken,leaseSeconds:60
  })),false);
  assert.equal(await uow.transaction(tx=>new PostgresRuntimeRepository(tx).renewOutboxMessage({
    messageId,ownerId:"lease-worker",fencingToken:message.fencingToken,leaseSeconds:60
  })),true);
  await uow.transaction(tx=>tx.query(
    "UPDATE outbox_messages SET lease_until=clock_timestamp()-interval '1 second' WHERE id=$1",[messageId]));
  assert.equal(await uow.transaction(tx=>new PostgresRuntimeRepository(tx).renewOutboxMessage({
    messageId,ownerId:"lease-worker",fencingToken:message.fencingToken,leaseSeconds:60
  })),false);
});
