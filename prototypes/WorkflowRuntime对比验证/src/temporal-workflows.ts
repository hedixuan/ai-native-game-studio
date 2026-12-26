import {
  ActivityCancellationType,
  condition,
  defineQuery,
  defineUpdate,
  proxyActivities,
  setHandler,
} from "@temporalio/workflow";
import type {
  ApprovalDecision,
  OperationResult,
  TemporalApprovalWorkflowInput,
  WorkflowRunStatus,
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
