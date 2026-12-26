export type WorkflowNodeStatus =
  | "pending"
  | "ready"
  | "running"
  | "waiting"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "reconciliation-required";

export type WorkflowRunStatus =
  | "running"
  | "waiting"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "reconciliation-required";

export type JoinPolicy = "all-succeeded" | "all-settled";

export type WorkflowNode =
  | {
      id: string;
      type: "start";
    }
  | {
      id: string;
      type: "task";
      operationName: string;
      input: Record<string, unknown>;
      risk: "R0" | "R1" | "R2" | "R3" | "R4";
    }
  | {
      id: string;
      type: "approval";
      approvalKey: string;
      expiresAfterMs: number;
    }
  | {
      id: string;
      type: "timer";
      durationMs: number;
    }
  | {
      id: string;
      type: "condition";
      inputPath: string;
      equals: string | number | boolean | null;
    }
  | {
      id: string;
      type: "parallel";
      branchEntryNodeIds: string[];
      joinNodeId: string;
    }
  | {
      id: string;
      type: "join";
      policy: JoinPolicy;
    }
  | {
      id: string;
      type: "end";
    };

export type WorkflowEdgeKind =
  | "next"
  | "true"
  | "false"
  | "branch";

export interface WorkflowEdge {
  from: string;
  to: string;
  kind: WorkflowEdgeKind;
}

export interface WorkflowDefinition {
  workflowId: string;
  version: number;
  entryNodeId: string;
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
}

export interface WorkflowRunInput {
  workflowRunId: string;
  projectId: string;
  taskRunId: string;
  definition: WorkflowDefinition;
  definitionHash: string;
  executorVersion: string;
  inputSnapshot: Record<string, unknown>;
  artifactVersionIds: string[];
}

export interface OperationIdentity {
  workflowRunId: string;
  nodeRunId: string;
  taskRunId: string;
  operationName: string;
  operationKey: string;
}

export type OperationResult =
  | { status: "succeeded"; value: unknown; operationId: string }
  | { status: "failed"; reason: string; operationId: string }
  | { status: "unknown"; reason: string; operationId: string };

export interface OperationPort {
  execute(input: {
    identity: OperationIdentity;
    payload: Record<string, unknown>;
    signal: AbortSignal;
    heartbeat(details?: unknown): void;
  }): Promise<OperationResult>;
  reconcile(identity: OperationIdentity): Promise<OperationResult>;
}

export interface ApprovalDecision {
  approvalKey: string;
  approvalRef: string;
  planHash: string;
  workspaceRevision: string;
  decidedBy: string;
  decidedAt: string;
  decision: "approved" | "rejected";
}

export interface WorkflowRunSnapshot {
  workflowRunId: string;
  workflowId: string;
  definitionVersion: number;
  definitionHash: string;
  executorVersion: string;
  status: WorkflowRunStatus;
  nodeStatuses: Record<string, WorkflowNodeStatus>;
  inputSnapshot: Record<string, unknown>;
  artifactVersionIds: string[];
  approvalDecisions: Record<string, ApprovalDecision>;
  operationResults: Record<string, OperationResult>;
  eventSequence: number;
}

export interface TemporalApprovalWorkflowInput {
  workflowRunId: string;
  taskRunId: string;
  approvalKey: string;
  approvalTimeoutMs: number;
  operationIdentity: OperationIdentity;
  operationPayload: Record<string, unknown>;
}

export interface WorkflowRuntimeAdapter {
  start(input: WorkflowRunInput): Promise<void>;
  getSnapshot(workflowRunId: string): Promise<WorkflowRunSnapshot>;
  submitApproval(
    workflowRunId: string,
    decision: ApprovalDecision,
  ): Promise<void>;
  cancel(workflowRunId: string, reason: string): Promise<void>;
  dispose(): Promise<void>;
}


export interface TemporalParallelWorkflowInput {
  workflowRunId: string;
  operations: Array<{
    identity: OperationIdentity;
    payload: Record<string, unknown>;
  }>;
}

export interface TemporalCancellableWorkflowInput {
  identity: OperationIdentity;
  payload: Record<string, unknown>;
}

export interface TemporalVersionedWorkflowInput {
  definitionVersion: number;
}
