import type {
  ToolCallContext,
  ToolDefinition,
  ToolInvoker,
  ToolOutcome,
} from "./contracts.ts";

export interface FakeToolRuntimePolicy {
  allowedProjectIds: ReadonlySet<string>;
  allowedTools: ReadonlySet<string>;
  currentWorkspaceRevision: string;
  validApprovals: ReadonlySet<string>;
  validPlanHashes: ReadonlySet<string>;
}

export interface OperationRecord {
  operationId: string;
  toolName: string;
  status: ToolOutcome["status"];
  projectId: string;
  agentRunId: string;
}

interface StoredOperation {
  toolName: string;
  inputFingerprint: string;
  outcome: ToolOutcome;
}

export class FakeToolRuntime implements ToolInvoker {
  readonly operations: OperationRecord[] = [];
  readonly #tools = new Map<string, ToolDefinition>();
  readonly #policy: FakeToolRuntimePolicy;
  readonly #operationsByKey = new Map<string, StoredOperation>();
  readonly #approvalClaims = new Map<string, string>();
  #nextId = 1;

  constructor(
    tools: ToolDefinition[],
    policy: FakeToolRuntimePolicy,
  ) {
    for (const tool of tools) this.#tools.set(tool.name, tool);
    this.#policy = policy;
  }

  async invoke(
    context: ToolCallContext,
    toolName: string,
    rawInput: unknown,
    signal?: AbortSignal,
  ): Promise<ToolOutcome> {
    const operationKey = context.toolCallId
      ? [context.projectId, context.taskRunId, context.agentRunId, context.toolCallId].join(":")
      : undefined;
    const inputFingerprint = JSON.stringify({ toolName, rawInput });

    if (operationKey) {
      const previous = this.#operationsByKey.get(operationKey);
      if (previous) {
        if (
          previous.toolName !== toolName ||
          previous.inputFingerprint !== inputFingerprint
        ) {
          return {
            status: "rejected",
            reason: "idempotency_key_conflict",
            operationId: previous.outcome.operationId,
          };
        }
        // A retry of the same platform operation returns its recorded outcome;
        // it never dispatches the side effect a second time.
        return previous.outcome;
      }
    }

    const operationId = `op-${this.#nextId++}`;
    const finish = (outcome: ToolOutcome): ToolOutcome => {
      this.#record(toolName, outcome, context);
      if (operationKey) {
        this.#operationsByKey.set(operationKey, {
          toolName,
          inputFingerprint,
          outcome,
        });
      }
      return outcome;
    };
    const definition = this.#tools.get(toolName);

    if (signal?.aborted) {
      return finish({
        status: "rejected",
        reason: "tool_invocation_cancelled_before_dispatch",
        operationId,
      });
    }

    if (!definition || !this.#policy.allowedTools.has(toolName)) {
      return finish({
        status: "rejected",
        reason: "tool_not_registered_or_not_allowed",
        operationId,
      });
    }

    if (!this.#policy.allowedProjectIds.has(context.projectId)) {
      return finish({
        status: "rejected",
        reason: "project_scope_denied",
        operationId,
      });
    }

    try {
      definition.parseInput(rawInput);
    } catch {
      return finish({
        status: "rejected",
        reason: "input_schema_invalid",
        operationId,
      });
    }

    if (
      definition.risk === "R2" ||
      definition.risk === "R3" ||
      definition.risk === "R4"
    ) {
      if (!context.toolCallId) {
        return finish({
          status: "rejected",
          reason: "tool_call_id_required",
          operationId,
        });
      }
      if (!context.approvalRef || !this.#policy.validApprovals.has(context.approvalRef)) {
        return finish({
          status: "rejected",
          reason: "approval_required_or_invalid",
          operationId,
        });
      }
      if (!context.planHash || !this.#policy.validPlanHashes.has(context.planHash)) {
        return finish({
          status: "rejected",
          reason: "plan_hash_invalid",
          operationId,
        });
      }
      if (context.workspaceRevision !== this.#policy.currentWorkspaceRevision) {
        return finish({
          status: "rejected",
          reason: "workspace_revision_stale",
          operationId,
        });
      }
      const claimedBy = this.#approvalClaims.get(context.approvalRef);
      if (claimedBy && claimedBy !== operationKey) {
        return finish({
          status: "rejected",
          reason: "approval_already_consumed",
          operationId,
        });
      }
    }

    if (signal?.aborted) {
      return finish({
        status: "rejected",
        reason: "tool_invocation_cancelled_before_dispatch",
        operationId,
      });
    }

    // This in-memory claim models the platform's atomic approval consumption.
    // Production must persist the approval claim and Operation record together.
    if (
      definition.risk === "R2" ||
      definition.risk === "R3" ||
      definition.risk === "R4"
    ) {
      this.#approvalClaims.set(context.approvalRef!, operationKey!);
    }

    return finish({
      status: "succeeded",
      value: { accepted: true },
      operationId,
    });
  }

  #record(
    toolName: string,
    outcome: ToolOutcome,
    context: ToolCallContext,
  ): void {
    this.operations.push({
      operationId: outcome.operationId,
      toolName,
      status: outcome.status,
      projectId: context.projectId,
      agentRunId: context.agentRunId,
    });
  }
}
