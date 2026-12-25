import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { PostgresEngineImportPersistenceAdapter } from "../src/engine-import-persistence-adapter.ts";
import type { EngineImportOperation, EngineResourceBinding } from "../src/engine-import-repository.ts";

const connectionString = process.env.DATABASE_URL;
const enabled = Boolean(connectionString);
let pool: Pool;
let persistence: PostgresEngineImportPersistenceAdapter;

before(() => {
  if (!enabled) return;
  pool = new Pool({ connectionString, max: 8 });
  persistence = new PostgresEngineImportPersistenceAdapter({
    pool,
    adapter: {
      describeCapabilities: async () => ({ adapterId: "fake-cocos", adapterVersion: "test", contractVersion: "1" }),
      preview: async () => ({ planHash: "unused", items: [] }),
      apply: async () => ({ operationRef: "unused" }),
      reconcile: async () => ({ items: [] }),
    },
    workspaceRevision: { capture: async () => ({ snapshotRef: "unused" }) },
    authorization: { verify: async () => ({ valid: true }) },
  });
});

after(async () => { if (pool) await pool.end(); });

function dbTest(name: string, fn: () => Promise<void>) {
  test(name, { skip: !enabled }, fn);
}

function makeOperation(): EngineImportOperation {
  const now = new Date().toISOString();
  return {
    id: randomUUID(),
    projectId: randomUUID(),
    engineProfileId: randomUUID(),
    artifactVersionId: randomUUID(),
    representationId: randomUUID(),
    sourceDigest: "sha256:source",
    importProfileRef: { id: "sprite-v1" },
    idempotency: { scope: "project:test:cocos", key: randomUUID(), requestDigest: "sha256:request" },
    adapter: { id: "fake-cocos", version: "test", contractVersion: "1" },
    plan: {
      hash: "sha256:plan",
      workspaceSnapshotRef: { revision: "workspace:1" },
      adapterPlanRef: { id: "plan:1" },
      adapterWorkspaceSnapshotRef: { revision: "target:1" },
      capabilitySnapshotRef: { revision: "capabilities:1" },
    },
    approvalRequired: false,
    approvalRef: null,
    adapterOperationRef: null,
    sourceTaskRunId: null,
    createdBy: "test-actor",
    createdAt: now,
    startedAt: null,
    completedAt: null,
    status: "planned",
    statusReason: null,
    lockRef: null,
    retryOfOperationId: null,
    supersedesOperationId: null,
    rowVersion: 1,
    items: [{
      id: randomUUID(),
      targetAssetDbUrl: `db://assets/${randomUUID()}.png`,
      targetNativePath: "assets/test.png",
      sourceContentRef: { digest: "sha256:source" },
      sourceDigest: "sha256:source",
      expectedAssetType: "cc.SpriteFrame",
      plannedAction: "import",
      status: "planned",
      adapterOperationRef: null,
      bindingId: null,
      observedAssetInfoDigest: null,
      error: null,
      rowVersion: 1,
    }],
    events: [{ type: "engine_import.planned", at: now, actorRef: "test-actor" }],
  };
}

dbTest("composes initial aggregate insert, item persistence, evidence and UUID outbox mapping", async () => {
  const operation = makeOperation();
  await persistence.ports.unitOfWork.transaction(async () => {
    await persistence.ports.operationRepository.save(operation);
    await persistence.ports.itemRepository.saveMany(operation.items);
    await persistence.ports.evidence.append({
      type: "engine_import.test_evidence",
      operationId: operation.id,
      actorRef: "test-actor",
      payload: { verified: true },
    });
    await persistence.ports.outbox.append({
      id: `evt:${operation.id}:planned`,
      type: "engine_import.planned",
      aggregateId: operation.id,
      occurredAt: operation.createdAt,
      payload: { planHash: operation.plan.hash },
    });
  });

  const loaded = await persistence.ports.operationRepository.findById(operation.id);
  assert.equal(loaded?.id, operation.id);
  assert.equal(loaded?.items[0]?.targetAssetDbUrl, operation.items[0]?.targetAssetDbUrl);

  const audit = await pool.query(
    "SELECT event_type,actor_ref FROM audit_events WHERE subject_id=$1",
    [operation.id],
  );
  assert.equal(audit.rowCount, 1);
  assert.equal(audit.rows[0]!.event_type, "engine_import.test_evidence");

  const outbox = await pool.query(
    "SELECT message_type,id FROM outbox_messages WHERE aggregate_id=$1",
    [operation.id],
  );
  assert.equal(outbox.rowCount, 1);
  assert.match(outbox.rows[0]!.id, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});

dbTest("fences aggregate writes through the persisted project-engine lease", async () => {
  const operation = makeOperation();
  await persistence.ports.unitOfWork.transaction(() =>
    persistence.ports.operationRepository.save(operation));

  const lock = await persistence.ports.lockManager.acquire({
    projectId: operation.projectId,
    engineProfileId: operation.engineProfileId,
    targets: operation.items.map(item => item.targetAssetDbUrl),
    ownerRef: operation.id,
  });
  operation.lockRef = lock.lockRef;
  operation.status = "applying";
  operation.rowVersion++;
  operation.events.push({
    type: "engine_import.applying",
    at: new Date().toISOString(),
    actorRef: "test-worker",
  });

  await persistence.ports.unitOfWork.transaction(() =>
    persistence.ports.operationRepository.save(operation));

  const loaded = await persistence.ports.operationRepository.findById(operation.id);
  assert.equal(loaded?.status, "applying");
  assert.equal(loaded?.rowVersion, 2);

  const released = await persistence.ports.lockManager.release({
    lockRef: lock.lockRef,
    ownerRef: operation.id,
  });
  assert.equal(released, true);
});
