import test from "node:test";
import assert from "node:assert/strict";
import { Worker } from "@temporalio/worker";
import { VersioningBehavior } from "@temporalio/common";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { fileURLToPath } from "node:url";
import { createTemporalActivities } from "../src/temporal-activities.ts";
import { FakeOperationPort } from "../src/fake-operation-port.ts";
import type {
  OperationIdentity,
  OperationResult,
  TemporalApprovalWorkflowInput,
} from "../src/contracts.ts";
import {
  approvalAndRetryWorkflow,
  queryWorkflowStatus,
  submitApproval,
} from "../src/temporal-workflows.ts";

const taskQueue = "workflow-runtime-comparison";

function makeInput(workflowRunId: string): TemporalApprovalWorkflowInput {
  const operationIdentity: OperationIdentity = {
    workflowRunId,
    nodeRunId: "publish-node-run",
    taskRunId: "publish-task-run",
    operationName: "project.publish",
    operationKey: `${workflowRunId}:publish-node-run:project.publish`,
  };
  return {
    workflowRunId,
    taskRunId: "publish-task-run",
    approvalKey: "approve-project-publish",
    approvalTimeoutMs: 60_000,
    operationIdentity,
    operationPayload: { target: "preview" },
  };
}

function approval(decision: "approved" | "rejected" = "approved") {
  return {
    approvalKey: "approve-project-publish",
    approvalRef: "approval-temporal-test",
    planHash: "plan-temporal-test",
    workspaceRevision: "workspace-revision-1",
    decidedBy: "human-reviewer-1",
    decidedAt: new Date().toISOString(),
    decision,
  } as const;
}

async function createWorker(
  env: TestWorkflowEnvironment,
  operationPort: FakeOperationPort,
) {
  return await Worker.create({
    connection: env.nativeConnection,
    taskQueue,
    workerDeploymentOptions: {
      version: {
        deploymentName: "ai-native-game-studio-workflow-runtime",
        buildId: "prototype-v0.1.0",
      },
      useWorkerVersioning: true,
      defaultVersioningBehavior: VersioningBehavior.PINNED,
    },
    workflowsPath: fileURLToPath(
      new URL("../src/temporal-workflows.ts", import.meta.url),
    ),
    activities: createTemporalActivities(operationPort),
  });
}

async function waitForStatus(
  handle: Awaited<ReturnType<typeof startWorkflow>>,
  expected: "waiting" | "running",
): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      const status = await handle.query(queryWorkflowStatus);
      if (status === expected) return;
    } catch {
      // The Workflow Task may not have registered the Query handler yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`workflow_status_timeout:${expected}`);
}

async function startWorkflow(
  env: TestWorkflowEnvironment,
  input: TemporalApprovalWorkflowInput,
) {
  return await env.client.workflow.start(approvalAndRetryWorkflow, {
    workflowId: input.workflowRunId,
    taskQueue,
    args: [input],
  });
}

test("Temporal persists approval wait and retries a committed Activity without duplicating the operation", { timeout: 60_000 }, async () => {
  const env = await TestWorkflowEnvironment.createTimeSkipping();
  const input = makeInput("temporal-approval-retry-1");
  const port = new FakeOperationPort({
    failAfterCommitOnceFor: new Set([input.operationIdentity.operationKey]),
  });
  const worker = await createWorker(env, port);
  let workerFinished = false;

  try {
    const handle = await startWorkflow(env, input);
    const workerRun = worker.runUntil(handle.result());
    await waitForStatus(handle, "waiting");
    await handle.executeUpdate(submitApproval, { args: [approval()] });

    const result = await workerRun;
    workerFinished = true;
    assert.equal(result.status, "succeeded");
    assert.equal(port.sideEffectCount, 1);
    assert.equal(port.attempts.get(input.operationIdentity.operationKey), 2);
    assert.equal(await handle.query(queryWorkflowStatus), "succeeded");
  } finally {
    try { worker.shutdown(); } catch { /* runUntil may have already shut it down */ }
    await env.teardown();
  }
});

test("Temporal resumes a persisted approval wait after the Worker process is replaced", { timeout: 60_000 }, async () => {
  const env = await TestWorkflowEnvironment.createTimeSkipping();
  const input = makeInput("temporal-worker-restart-1");
  const port = new FakeOperationPort();
  const firstWorker = await createWorker(env, port);
  let stopFirstWorker!: () => void;
  const firstWorkerStop = new Promise<void>((resolve) => { stopFirstWorker = resolve; });
  const firstWorkerRun = firstWorker.runUntil(firstWorkerStop);

  let secondWorker: Worker | undefined;
  let secondWorkerRun: Promise<OperationResult> | undefined;
  try {
    const handle = await startWorkflow(env, input);
    await waitForStatus(handle, "waiting");

    stopFirstWorker();
    await firstWorkerRun;

    secondWorker = await createWorker(env, port);
    secondWorkerRun = secondWorker.runUntil(handle.result());

    await handle.executeUpdate(submitApproval, { args: [approval()] });
    const result = await secondWorkerRun!;

    assert.equal(result.status, "succeeded");
    assert.equal(port.sideEffectCount, 1);
    assert.equal(await handle.query(queryWorkflowStatus), "succeeded");
  } finally {
    stopFirstWorker();
    await firstWorkerRun.catch(() => undefined);
    if (secondWorker) {
      try { secondWorker.shutdown(); } catch { /* runUntil may have already shut it down */ }
    }
    await secondWorkerRun?.catch(() => undefined);
    await env.teardown();
  }
});

test("Temporal rejects an approval for another approval key without dispatching an Operation", { timeout: 60_000 }, async () => {
  const env = await TestWorkflowEnvironment.createTimeSkipping();
  const input = makeInput("temporal-approval-mismatch-1");
  const port = new FakeOperationPort();
  const worker = await createWorker(env, port);
  let workerFinished = false;

  try {
    const handle = await startWorkflow(env, input);
    const workerRun = worker.runUntil(handle.result());
    await waitForStatus(handle, "waiting");
    await assert.rejects(
      handle.executeUpdate(submitApproval, {
        args: [{ ...approval(), approvalKey: "different-approval" }],
      }),
      /approval_key_mismatch/,
    );
    assert.equal(port.sideEffectCount, 0);
    await handle.executeUpdate(submitApproval, { args: [approval("rejected")] });
    const result = await workerRun;
    workerFinished = true;
    assert.equal(result.status, "failed");
    if (result.status === "failed") assert.equal(result.reason, "approval_rejected");
    assert.equal(port.sideEffectCount, 0);
  } finally {
    try { worker.shutdown(); } catch { /* runUntil may have already shut it down */ }
    await env.teardown();
  }
});
