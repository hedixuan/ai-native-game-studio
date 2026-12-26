import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { PostgresWorkflowStore } from "../src/postgres-workflow-store.ts";
import { approvalAndRetryWorkflow } from "../src/fixtures.ts";
import type { OperationIdentity, WorkflowRunInput } from "../src/contracts.ts";

const databaseUrl = process.env.DATABASE_URL;

test("PostgreSQL Workflow Store persistence and concurrency invariants", {
  skip: !databaseUrl,
  timeout: 30_000,
}, async (t) => {
  const pool = new Pool({ connectionString: databaseUrl, max: 6 });
  const store = new PostgresWorkflowStore(pool);
  await t.after(async () => { await pool.end(); });
  await store.migrate();

  async function createRun() {
    const input: WorkflowRunInput = {
      workflowRunId: randomUUID(),
      projectId: randomUUID(),
      taskRunId: randomUUID(),
      definition: approvalAndRetryWorkflow,
      definitionHash: "a".repeat(64),
      executorVersion: "postgres-runtime-test-v1",
      inputSnapshot: { request: "publish project" },
      artifactVersionIds: [],
    };
    const nodeRunIds = await store.createRun(input);
    return { input, nodeRunIds };
  }

  async function cleanup(workflowRunId: string) {
    await pool.query("DELETE FROM workflow_runs WHERE workflow_run_id=$1", [workflowRunId]);
  }

  await t.test("creates a version-pinned run and appends ordered events", async () => {
    const { input } = await createRun();
    try {
      const nextSequence = await store.appendEvent({
        workflowRunId: input.workflowRunId,
        eventType: "workflow.waiting",
        source: "runtime",
        payload: { reason: "fixture-event" },
      });
      assert.equal(nextSequence, 2);
      const events = await pool.query(
        "SELECT sequence FROM workflow_events WHERE workflow_run_id=$1 ORDER BY sequence",
        [input.workflowRunId],
      );
      assert.deepEqual(events.rows.map((row) => Number(row.sequence)), [1, 2]);
      const run = await pool.query(
        "SELECT definition_version, definition_hash, executor_version FROM workflow_runs WHERE workflow_run_id=$1",
        [input.workflowRunId],
      );
      assert.equal(run.rows[0].definition_version, 1);
      assert.equal(run.rows[0].definition_hash, "a".repeat(64));
      assert.equal(run.rows[0].executor_version, "postgres-runtime-test-v1");
    } finally {
      await cleanup(input.workflowRunId);
    }
  });

  await t.test("concurrent event appends allocate a gap-free, unique sequence", async () => {
    const { input } = await createRun();
    try {
      const sequences = await Promise.all(
        Array.from({ length: 16 }, (_, index) => store.appendEvent({
          workflowRunId: input.workflowRunId,
          eventType: "workflow.test.concurrent",
          source: "runtime",
          payload: { index },
        })),
      );
      assert.equal(new Set(sequences).size, 16);
      assert.deepEqual([...sequences].sort((a, b) => a - b),
        Array.from({ length: 16 }, (_, index) => index + 2));
      const events = await pool.query(
        "SELECT sequence FROM workflow_events WHERE workflow_run_id=$1 ORDER BY sequence",
        [input.workflowRunId],
      );
      assert.deepEqual(events.rows.map((row) => Number(row.sequence)),
        Array.from({ length: 17 }, (_, index) => index + 1));
    } finally {
      await cleanup(input.workflowRunId);
    }
  });

  await t.test("concurrent NodeRun claims have exactly one winner", async () => {
    const { input } = await createRun();
    try {
      const claims = await Promise.all(
        Array.from({ length: 12 }, (_, index) => store.claimReadyNode({
          ownerId: `concurrent-worker-${index}`,
          leaseSeconds: 30,
        })),
      );
      const winners = claims.filter((claim) => claim !== null);
      assert.equal(winners.length, 1);
      assert.equal(winners[0]?.nodeId, "prepare");
    } finally {
      await cleanup(input.workflowRunId);
    }
  });

  await t.test("fencing prevents an expired Worker from completing a reclaimed NodeRun", async () => {
    const { input, nodeRunIds } = await createRun();
    try {
      const first = await store.claimReadyNode({ ownerId: "worker-old", leaseSeconds: 30 });
      assert.ok(first);
      assert.equal(first.nodeId, "prepare");

      await pool.query(
        "UPDATE workflow_node_runs SET lease_until=clock_timestamp()-interval '1 second' WHERE node_run_id=$1",
        [first.nodeRunId],
      );
      const second = await store.claimReadyNode({ ownerId: "worker-new", leaseSeconds: 30 });
      assert.ok(second);
      assert.equal(second.nodeRunId, first.nodeRunId);
      assert.ok(second.fencingToken > first.fencingToken);
      assert.equal(second.attemptCount, 2);

      const staleCompletion = await store.completeNode({
        nodeRunId: first.nodeRunId,
        ownerId: first.leaseOwner,
        fencingToken: first.fencingToken,
        status: "succeeded",
        output: { stale: true },
      });
      assert.equal(staleCompletion, false);

      const validCompletion = await store.completeNode({
        nodeRunId: second.nodeRunId,
        ownerId: second.leaseOwner,
        fencingToken: second.fencingToken,
        status: "succeeded",
        output: { accepted: true },
      });
      assert.equal(validCompletion, true);
      assert.ok(nodeRunIds.prepare);
    } finally {
      await cleanup(input.workflowRunId);
    }
  });

  await t.test("NodeRun state and event append roll back together", async () => {
    const { input } = await createRun();
    const claim = await store.claimReadyNode({ ownerId: "worker-atomic", leaseSeconds: 30 });
    assert.ok(claim);
    const suffix = randomUUID().replaceAll("-", "");
    const functionName = `fail_workflow_event_${suffix}`;
    const triggerName = `fail_workflow_event_trigger_${suffix}`;
    try {
      await pool.query(`
        CREATE FUNCTION ${functionName}() RETURNS trigger AS $
        BEGIN
          IF NEW.event_type = 'workflow.node.succeeded' THEN
            RAISE EXCEPTION 'simulated_event_write_failure';
          END IF;
          RETURN NEW;
        END;
        $ LANGUAGE plpgsql
      `);
      await pool.query(`
        CREATE TRIGGER ${triggerName}
        BEFORE INSERT ON workflow_events
        FOR EACH ROW EXECUTE FUNCTION ${functionName}()
      `);
      await assert.rejects(
        store.completeNode({
          nodeRunId: claim.nodeRunId,
          ownerId: claim.leaseOwner,
          fencingToken: claim.fencingToken,
          status: "succeeded",
          output: { committed: true },
        }),
        /simulated_event_write_failure/,
      );
      const node = await pool.query(
        "SELECT status FROM workflow_node_runs WHERE node_run_id=$1",
        [claim.nodeRunId],
      );
      assert.equal(node.rows[0].status, "running");
      const events = await pool.query(
        "SELECT event_type FROM workflow_events WHERE workflow_run_id=$1 ORDER BY sequence",
        [input.workflowRunId],
      );
      assert.deepEqual(events.rows.map((row) => row.event_type), ["workflow.started", "workflow.node.running"]);
    } finally {
      await pool.query(`DROP TRIGGER IF EXISTS ${triggerName} ON workflow_events`);
      await pool.query(`DROP FUNCTION IF EXISTS ${functionName}()`);
      await cleanup(input.workflowRunId);
    }
  });

  await t.test("approval is bound to plan and workspace revision, then consumed once with its Operation", async () => {
    const { input, nodeRunIds } = await createRun();
    const approvalRef = randomUUID();
    const planHash = "b".repeat(64);
    const workspaceRevision = "workspace-revision-17";
    const operationIdentity: OperationIdentity = {
      workflowRunId: input.workflowRunId,
      nodeRunId: nodeRunIds.publish,
      taskRunId: input.taskRunId,
      operationName: "project.publish",
      operationKey: `${input.workflowRunId}:publish:project.publish`,
    };
    const operationInput = { target: "preview" };
    try {
      await store.createApproval({
        approvalId: randomUUID(),
        workflowRunId: input.workflowRunId,
        nodeRunId: nodeRunIds.approval,
        approvalKey: "approve-project-publish",
        approvalRef,
        planHash,
        workspaceRevision,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      });

      const staleDecision = await store.decideApproval({
        approvalRef,
        planHash: "c".repeat(64),
        workspaceRevision,
        decidedBy: "reviewer-1",
        decision: "approved",
      });
      assert.equal(staleDecision, false);

      const decision = await store.decideApproval({
        approvalRef,
        planHash,
        workspaceRevision,
        decidedBy: "reviewer-1",
        decision: "approved",
      });
      assert.equal(decision, true);

      const first = await store.consumeApprovalAndInsertOperation({
        approvalRef,
        planHash,
        workspaceRevision,
        operationId: randomUUID(),
        identity: operationIdentity,
        inputHash: "d".repeat(64),
        inputSnapshot: operationInput,
      });
      assert.ok(first);
      assert.equal(first.created, true);
      assert.equal(first.operation.status, "pending");

      const replay = await store.consumeApprovalAndInsertOperation({
        approvalRef,
        planHash,
        workspaceRevision,
        operationId: randomUUID(),
        identity: operationIdentity,
        inputHash: "d".repeat(64),
        inputSnapshot: operationInput,
      });
      assert.ok(replay);
      assert.equal(replay.created, false);
      assert.equal(replay.operation.operationId, first.operation.operationId);

      const differentOperation = await store.consumeApprovalAndInsertOperation({
        approvalRef,
        planHash,
        workspaceRevision,
        operationId: randomUUID(),
        identity: {
          ...operationIdentity,
          operationKey: `${operationIdentity.operationKey}:other`,
        },
        inputHash: "e".repeat(64),
        inputSnapshot: operationInput,
      });
      assert.equal(differentOperation, null);
    } finally {
      await cleanup(input.workflowRunId);
    }
  });

  await t.test("Operation key deduplicates retries and expired dispatch becomes unknown, never auto-retried", async () => {
    const { input, nodeRunIds } = await createRun();
    const identity: OperationIdentity = {
      workflowRunId: input.workflowRunId,
      nodeRunId: nodeRunIds.prepare,
      taskRunId: input.taskRunId,
      operationName: "project.prepare",
      operationKey: `${input.workflowRunId}:prepare:project.prepare`,
    };
    try {
      const first = await store.insertOperation({
        operationId: randomUUID(),
        identity,
        inputHash: "f".repeat(64),
        inputSnapshot: { source: "starter-template" },
      });
      assert.equal(first.created, true);

      const retry = await store.insertOperation({
        operationId: randomUUID(),
        identity,
        inputHash: "f".repeat(64),
        inputSnapshot: { source: "starter-template" },
      });
      assert.equal(retry.created, false);
      assert.equal(retry.operation.operationId, first.operation.operationId);

      await assert.rejects(
        store.insertOperation({
          operationId: randomUUID(),
          identity,
          inputHash: "0".repeat(64),
          inputSnapshot: { source: "different-input" },
        }),
        /operation_key_input_conflict/,
      );

      const concurrentClaims = await Promise.all(
        Array.from({ length: 10 }, (_, index) => store.claimOperation({
          operationKey: identity.operationKey,
          ownerId: `operation-worker-${index}`,
          leaseSeconds: 30,
        })),
      );
      const winners = concurrentClaims.filter((candidate) => candidate !== null);
      assert.equal(winners.length, 1);
      const claim = winners[0]!;
      assert.equal(claim.status, "running");

      await pool.query(
        "UPDATE workflow_operations SET lease_until=clock_timestamp()-interval '1 second' WHERE operation_key=$1",
        [identity.operationKey],
      );
      const lost = await store.claimOperation({
        operationKey: identity.operationKey,
        ownerId: "operation-worker-new",
        leaseSeconds: 30,
      });
      assert.ok(lost);
      assert.equal(lost.status, "unknown");

      const staleResult = await store.recordOperationResult({
        operationKey: identity.operationKey,
        ownerId: "operation-worker-old",
        fencingToken: claim.fencingToken,
        result: {
          status: "succeeded",
          value: { accepted: true },
          operationId: claim.operationId,
        },
      });
      assert.equal(staleResult, false);
      const redispatch = await store.claimOperation({
        operationKey: identity.operationKey,
        ownerId: "operation-worker-third",
        leaseSeconds: 30,
      });
      assert.equal(redispatch, null);
    } finally {
      await cleanup(input.workflowRunId);
    }
  });
});
