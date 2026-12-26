export type ToolRisk = "R0" | "R1" | "R2" | "R3" | "R4";

export type ToolOutcome =
  | { status: "succeeded"; value: unknown; operationId: string }
  | { status: "rejected"; reason: string; operationId: string }
  | { status: "failed"; reason: string; operationId: string }
  | { status: "unknown"; reason: string; operationId: string };

export interface ToolCallContext {
  projectId: string;
  taskRunId: string;
  agentRunId: string;
  workspaceId: string;
  approvalRef?: string;
  planHash?: string;
  workspaceRevision?: string;
  toolCallId?: string;
}

/** JSON Schema Draft 2020-12 object exposed to the Harness and model. */
export interface ToolInputSchema {
  readonly [keyword: string]: unknown;
}

export interface ToolDefinition<TInput = unknown> {
  name: string;
  risk: ToolRisk;
  description: string;
  inputSchema: ToolInputSchema;
  /** Authoritative platform-side validation; never trust Harness validation alone. */
  parseInput(value: unknown): TInput;
}

export interface ToolInvoker {
  /**
   * signal is a cooperative cancellation request, not proof that side effects
   * were rolled back. Implementations must still return unknown when outcome
   * reconciliation is required.
   */
  invoke(
    context: ToolCallContext,
    toolName: string,
    input: unknown,
    signal?: AbortSignal,
  ): Promise<ToolOutcome>;
}

export type NormalizedEventKind =
  | "run.started"
  | "model.requested"
  | "model.delta"
  | "tool.proposed"
  | "tool.authorization.decided"
  | "tool.started"
  | "tool.completed"
  | "tool.failed"
  | "run.paused"
  | "run.resumed"
  | "run.cancel_requested"
  | "run.interrupted"
  | "run.completed"
  | "run.failed";

export interface NormalizedEvent {
  eventId: string;
  agentRunId: string;
  taskRunId: string;
  harnessId: string;
  harnessVersion: string;
  sequence: number;
  occurredAt: string;
  correlationId: string;
  source: "harness" | "platform" | "tool-runtime";
  kind: NormalizedEventKind;
  payload?: Record<string, unknown>;
}

export interface HarnessCapabilities {
  streaming: boolean;
  customTools: boolean;
  pauseResume: "native" | "snapshot" | "unsupported";
  cancellation: "native" | "best-effort" | "unsupported";
  processIsolation: "in-process" | "child-process";
  sessionPersistence: "native" | "host-managed" | "none";
}

export interface HarnessApprovalDecision {
  toolCallId: string;
  decision: "approve" | "reject";
  approvalRef?: string;
  planHash?: string;
  workspaceRevision?: string;
}

export interface HarnessApprovalRequest {
  toolCallId: string;
  toolName: string;
  arguments: string;
  risk: ToolRisk;
}

export interface HarnessRunRequest {
  context: ToolCallContext;
  prompt: string;
  tools: ToolDefinition[];
  toolInvoker: ToolInvoker;
  approvalDecisions?: HarnessApprovalDecision[];
  emit(event: Omit<NormalizedEvent, "eventId" | "sequence" | "occurredAt">): void;
}

export interface HarnessRunSnapshot {
  harnessId: string;
  harnessVersion: string;
  agentDefinitionVersion: string;
  agentRunId: string;
  taskRunId: string;
  projectId: string;
  workspaceId: string;
  opaqueState: string;
  createdAt: string;
  pendingApprovals?: HarnessApprovalRequest[];
}

export interface HarnessRunResult {
  status: "completed" | "paused" | "interrupted" | "failed";
  output?: string;
  snapshot?: HarnessRunSnapshot;
  approvalRequests?: HarnessApprovalRequest[];
  error?: string;
}

export interface HarnessAdapter {
  readonly harnessId: string;
  readonly harnessVersion: string;
  readonly capabilities: HarnessCapabilities;
  start(request: HarnessRunRequest): Promise<HarnessRunResult>;
  resume?(
    request: HarnessRunRequest,
    snapshot: HarnessRunSnapshot,
  ): Promise<HarnessRunResult>;
  cancel(agentRunId: string, reason: string): Promise<void>;
  dispose(): Promise<void>;
}
