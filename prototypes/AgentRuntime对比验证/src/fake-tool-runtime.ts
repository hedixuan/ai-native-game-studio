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

export class FakeToolRuntime implements ToolInvoker {
  readonly operations: OperationRecord[] = [];
  readonly #tools = new Map<string, ToolDefinition>();
  readonly #policy: FakeToolRuntimePolicy;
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
    const operationId = `op-${this.#nextId++}`;
    const definition = this.#tools.get(toolName);

    if (signal?.aborted) {
      return this.#record(toolName, {
        status: "rejected",
        reason: "tool_invocation_cancelled_before_dispatch",
        operationId,
      }, context);
    }

    if (!definition || !this.#policy.allowedTools.has(toolName)) {
      return this.#record(toolName, {
        status: "rejected",
        reason: "tool_not_registered_or_not_allowed",
        operationId,
      }, context);
    }

    if (!this.#policy.allowedProjectIds.has(context.projectId)) {
      return this.#record(toolName, {
        status: "rejected",
        reason: "project_scope_denied",
        operationId,
      }, context);
    }

    if (definition.risk === "R2" || definition.risk === "R3" || definition.risk === "R4") {
      if (!context.approvalRef || !this.#policy.validApprovals.has(context.approvalRef)) {
        return this.#record(toolName, {
          status: "rejected",
          reason: "approval_required_or_invalid",
          operationId,
        }, context);
      }
      if (!context.planHash || !this.#policy.validPlanHashes.has(context.planHash)) {
        return this.#record(toolName, {
          status: "rejected",
          reason: "plan_hash_invalid",
          operationId,
        }, context);
      }
      if (context.workspaceRevision !== this.#policy.currentWorkspaceRevision) {
        return this.#record(toolName, {
          status: "rejected",
          reason: "workspace_revision_stale",
          operationId,
        }, context);
      }
    }

    try {
      definition.parseInput(rawInput);
    } catch {
      return this.#record(toolName, {
        status: "rejected",
        reason: "input_schema_invalid",
        operationId,
      }, context);
    }

    if (signal?.aborted) {
      return this.#record(toolName, {
        status: "rejected",
        reason: "tool_invocation_cancelled_before_dispatch",
        operationId,
      }, context);
    }

    return this.#record(toolName, {
      status: "succeeded",
      value: { accepted: true },
      operationId,
    }, context);
  }

  #record(
    toolName: string,
    outcome: ToolOutcome,
    context: ToolCallContext,
  ): ToolOutcome {
    this.operations.push({
      operationId: outcome.operationId,
      toolName,
      status: outcome.status,
      projectId: context.projectId,
      agentRunId: context.agentRunId,
    });
    return outcome;
  }
}
