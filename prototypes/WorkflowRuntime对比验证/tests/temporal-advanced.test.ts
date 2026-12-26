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
  TemporalParallelWorkflowInput,
  TemporalCancellableWorkflowInput,
} from "../src/contracts.ts";
import {
  cancellableOperationWorkflow,
  parallelOperationsWorkflow,
  queryVersionedWorkflowStatus,
  releaseVersionedWorkflow,
  versionPinnedWorkflow,
} from "../src/temporal-workflows.ts";

const taskQueue = "workflow-runtime-advanced";

async function createWorker(
  env: TestWorkflowEnvironment,
  port: FakeOperationPort,
  buildId: string,
) {
  return await Worker.create({
    connection: env.nativeConnection,
    taskQueue,
    workerDeploymentOptions: {
      version: {
        deploymentName: "ai-native-game-studio-workflow-runtime",
        buildId,
      },
      useWorkerVersioning: true,
      defaultVersioningBehavior: VersioningBehavior.PINNED,
    },
    workflowsPath: fileURLToPath(
      new URL("../src/temporal-workflows.ts", import.meta.url),
    ),
    activities: createTemporalActivities(port),
  });
}

function identity(workflowRunId: string, nodeId: string): OperationIdentity {
  return {
    workflowRunId,
    nodeRunId: nodeId,
    taskRunId: `${workflowRunId}:task`,
    operationName: `test.${nodeId}`,
    operationKey: `${workflowRunId}:${nodeId}`,
  };
}

test("Temporal executes parallel branches and joins after both Activities settle", { timeout: 90_000 }, async () => {
  const env = await TestWorkflowEnvironment.createTimeSkipping();
  const port = new FakeOperationPort({ executionDelayMs: 30 });
  const worker = await createWorker(env, port, "parallel-v1");
  let stop!: () => void;
  const stopped = new Promise<void>((resolve) => { stop = resolve; });
  const workerRun = worker.runUntil(stopped);
  const workflowRunId = "temporal-parallel-join-1";
  const input: TemporalParallelWorkflowInput = {
    workflowRunId,
    operations: [
      { identity: identity(workflowRunId, "art"), payload: { asset: "sprite" } },
      { identity: identity(workflowRunId, "code"), payload: { feature: "inventory" } },
    ],
  };
  try {
    const handle = await env.client.workflow.start(parallelOperationsWorkflow, {
      workflowId: workflowRunId,
      taskQueue,
      args: [input],
    });
    const results = await handle.result();
    assert.equal(results.length, 2);
    assert.ok(results.every((result) => result.status === "succeeded"));
    assert.equal(port.sideEffectCount, 2);
  } finally {
    stop();
    await workerRun;
    await env.teardown();
  }
});

test("Temporal cancellation waits for Activity cancellation and does not claim side-effect rollback", { timeout: 90_000 }, async () => {
  const env = await TestWorkflowEnvironment.createTimeSkipping();
  const port = new FakeOperationPort({ executionDelayMs: 5_000 });
  const worker = await createWorker(env, port, "cancellation-v1");
  let stop!: () => void;
  const stopped = new Promise<void>((resolve) => { stop = resolve; });
  const workerRun = worker.runUntil(stopped);
  const workflowRunId = "temporal-cancellation-1";
  const input: TemporalCancellableWorkflowInput = {
    identity: identity(workflowRunId, "long-operation"),
    payload: { action: "long-running" },
  };
  try {
    const handle = await env.client.workflow.start(cancellableOperationWorkflow, {
      workflowId: workflowRunId,
      taskQueue,
      args: [input],
    });
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if ((port.attempts.get(input.identity.operationKey) ?? 0) > 0) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(port.attempts.get(input.identity.operationKey), 1);
    await handle.cancel();
    await assert.rejects(handle.result());
    assert.ok(port.cancelledOperationKeys.has(input.identity.operationKey));
    assert.equal(port.sideEffectCount, 0);
  } finally {
    stop();
    await workerRun;
    await env.teardown();
  }
});

test("Temporal Worker Versioning keeps a Pinned execution on its original build", { timeout: 120_000 }, async () => {
  const env = await TestWorkflowEnvironment.createTimeSkipping();
  const port = new FakeOperationPort();
  const oldWorkflowId = "temporal-worker-version-v1";
  const workerV1 = await createWorker(env, port, "build-v1");
  let stopV1!: () => void;
  const stoppedV1 = new Promise<void>((resolve) => { stopV1 = resolve; });
  const workerRunV1 = workerV1.runUntil(stoppedV1);
  let workerV2: Worker | undefined;
  let stopV2: (() => void) | undefined;
  let workerRunV2: Promise<void> | undefined;
  let replacementV1: Worker | undefined;
  try {
    const oldHandle = await env.client.workflow.start(versionPinnedWorkflow, {
      workflowId: oldWorkflowId,
      taskQueue,
      args: [{ definitionVersion: 1 }],
    });
    for (let attempt = 0; attempt < 100; attempt += 1) {
      try {
        if (await oldHandle.query(queryVersionedWorkflowStatus) === "waiting") break;
      } catch {
        // Wait until the first Workflow Task registers the Query handler.
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(await oldHandle.query(queryVersionedWorkflowStatus), "waiting");

    stopV1();
    await workerRunV1;

    workerV2 = await createWorker(env, port, "build-v2");
    const stoppedV2 = new Promise<void>((resolve) => { stopV2 = resolve; });
    workerRunV2 = workerV2.runUntil(stoppedV2);

    const newHandle = await env.client.workflow.start(versionPinnedWorkflow, {
      workflowId: "temporal-worker-version-v2",
      taskQueue,
      args: [{ definitionVersion: 2 }],
    });
    for (let attempt = 0; attempt < 100; attempt += 1) {
      try {
        if (await newHandle.query(queryVersionedWorkflowStatus) === "waiting") break;
      } catch {
        // Wait until the v2 Workflow Task registers its Query handler.
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(await newHandle.query(queryVersionedWorkflowStatus), "waiting");
    await newHandle.signal(releaseVersionedWorkflow);
    assert.equal(await newHandle.result(), 2);

    await oldHandle.signal(releaseVersionedWorkflow);
    await new Promise((resolve) => setTimeout(resolve, 250));
    stopV2?.();
    await workerRunV2;

    replacementV1 = await createWorker(env, port, "build-v1");
    const oldRun = replacementV1.runUntil(oldHandle.result());
    assert.equal(await oldRun, 1);
  } finally {
    stopV1();
    await workerRunV1.catch(() => undefined);
    stopV2?.();
    await workerRunV2?.catch(() => undefined);
    try { workerV2?.shutdown(); } catch { /* Worker may already have stopped */ }
    try { replacementV1?.shutdown(); } catch { /* runUntil may have stopped it */ }
    await env.teardown();
  }
});
