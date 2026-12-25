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
  ): Promise<ToolOutcome> {
    const operationId = `op-${this.#nextId++}`;
    const definition = this.#tools.get(toolName);

    if (!definition || !this.#policy.allowedTools.has(toolName)) {
      return this.#record({
        operationId,
        toolName,
        status: "rejected",
        reason: "tool_not_registered_or_not_allowed",
      }, context);
    }

    if (!this.#policy.allowedProjectIds.has(context.projectId)) {
      return this.#record({
        operationId,
        toolName,
        status: "rejected",
        reason: "project_scope_denied",
      }, context);
    }

    if (definition.risk === "R2" || definition.risk === "R3" || definition.risk === "R4") {
      if (!context.approvalRef || !this.#policy.validApprovals.has(context.approvalRef)) {
        return this.#record({
          operationId,
          toolName,
          status: "rejected",
          reason: "approval_required_or_invalid",
        }, context);
      }
    }

    if (definition.risk === "R2" || definition.risk === "R3" || definition.risk === "R4") {
      if (!context.planHash || !this.#policy.validPlanHashes.has(context.planHash)) {
        return this.#record({
          operationId,
          toolName,
          status: "rejected",
          reason: "plan_hash_invalid",
        }, context);
      }
      if (context.workspaceRevision !== this.#policy.currentWorkspaceRevision) {
        return this.#record({
          operationId,
          toolName,
          status: "rejected",
          reason: "workspace_revision_stale",
        }, context);
      }
    }

    try {
      definition.parseInput(rawInput);
    } catch {
      return this.#record({
        operationId,
        toolName,
        status: "rejected",
        reason: "input_schema_invalid",
      }, context);
    }

    return this.#record({
      operationId,
      toolName,
      status: "succeeded",
      value: { accepted: true },
    }, context);
  }

  #record(
    outcome: ToolOutcome,
    context: ToolCallContext,
  ): ToolOutcome {
    this.operations.push({
      operationId: outcome.operationId,
      toolName: this.operations.length >= 0 ? "" : "",
      status: outcome.status,
      projectId: context.projectId,
      agentRunId: context.agentRunId,
    });
    const record = this.operations[this.operations.length - 1];
    record.toolName = this.#tools.has(record.toolName) ? record.toolName : record.toolName;
    return outcome;
  }
}
