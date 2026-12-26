import {
  ActivityCancellationType,
  condition,
  defineQuery,
  defineSignal,
  defineUpdate,
  proxyActivities,
  setHandler,
} from "@temporalio/workflow";
import type {
  ApprovalDecision,
  OperationResult,
  TemporalApprovalWorkflowInput,
  WorkflowRunStatus,
  TemporalParallelWorkflowInput,
  TemporalCancellableWorkflowInput,
  TemporalVersionedWorkflowInput,
} from "./contracts.ts";
import type { TemporalActivities } from "./temporal-activities.ts";

const activities = proxyActivities<TemporalActivities>({
  startToCloseTimeout: "1 minute",
  heartbeatTimeout: "10 seconds",
  retry: {
    initialInterval: "10 milliseconds",
    maximumAttempts: 3,
  },
  cancellationType: ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
});

export const submitApproval = defineUpdate<void, [ApprovalDecision]>(
  "submitApproval",
);

export const queryWorkflowStatus = defineQuery<WorkflowRunStatus>(
  "queryWorkflowStatus",
);

export async function approvalAndRetryWorkflow(
  input: TemporalApprovalWorkflowInput,
): Promise<OperationResult> {
  let status: WorkflowRunStatus = "waiting";
  let decision: ApprovalDecision | undefined;
  const deadline = Date.now() + input.approvalTimeoutMs;

  setHandler(queryWorkflowStatus, () => status);
  setHandler(submitApproval, (incoming) => {
    if (decision) throw new Error("approval_already_submitted");
    if (incoming.approvalKey !== input.approvalKey) {
      throw new Error("approval_key_mismatch");
    }
    if (Date.now() > deadline) throw new Error("approval_expired");
    if (
      !incoming.approvalRef.trim() ||
      !incoming.planHash.trim() ||
      !incoming.workspaceRevision.trim() ||
      !incoming.decidedBy.trim() ||
      !Number.isFinite(Date.parse(incoming.decidedAt))
    ) {
      throw new Error("approval_decision_incomplete");
    }
    decision = incoming;
  });

  const received = await condition(() => decision !== undefined, input.approvalTimeoutMs);
  if (!received || !decision) {
    status = "failed";
    return {
      status: "failed",
      reason: "approval_timeout",
      operationId: `approval:${input.workflowRunId}:${input.approvalKey}`,
    };
  }

  if (decision.decision === "rejected") {
    status = "failed";
    return {
      status: "failed",
      reason: "approval_rejected",
      operationId: `approval:${input.workflowRunId}:${input.approvalKey}`,
    };
  }

  status = "running";
  const result = await activities.executeOperation({
    identity: input.operationIdentity,
    payload: input.operationPayload,
  });
  status = result.status === "succeeded"
    ? "succeeded"
    : result.status === "unknown"
      ? "reconciliation-required"
      : "failed";
  return result;
}


export const releaseVersionedWorkflow = defineSignal("releaseVersionedWorkflow");
export const queryVersionedWorkflowStatus = defineQuery<"waiting" | "released">(
  "queryVersionedWorkflowStatus",
);

export async function parallelOperationsWorkflow(
  input: TemporalParallelWorkflowInput,
): Promise<OperationResult[]> {
  return await Promise.all(input.operations.map((operation) =>
    activities.executeOperation({
      identity: operation.identity,
      payload: operation.payload,
    }),
  ));
}

export async function cancellableOperationWorkflow(
  input: TemporalCancellableWorkflowInput,
): Promise<OperationResult> {
  return await activities.executeOperation({
    identity: input.identity,
    payload: input.payload,
  });
}

export async function versionPinnedWorkflow(
  input: TemporalVersionedWorkflowInput,
): Promise<number> {
  let status: "waiting" | "released" = "waiting";
  let released = false;
  setHandler(queryVersionedWorkflowStatus, () => status);
  setHandler(releaseVersionedWorkflow, () => {
    released = true;
    status = "released";
  });
  await condition(() => released);
  return input.definitionVersion;
}
