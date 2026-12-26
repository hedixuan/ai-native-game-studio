import { createHash } from "node:crypto";
import {
  Agent,
  Runner,
  RunState,
  tool,
} from "@openai/agents";
import type { RunToolApprovalItem } from "@openai/agents";
import type {
  HarnessAdapter,
  HarnessApprovalDecision,
  HarnessApprovalRequest,
  HarnessCapabilities,
  HarnessRunRequest,
  HarnessRunResult,
  HarnessRunSnapshot,
  NormalizedEventKind,
  ToolCallContext,
  ToolDefinition,
  ToolOutcome,
} from "./contracts.ts";

export interface OpenAIAgentsAdapterOptions {
  model: ConstructorParameters<typeof Agent>[0]["model"];
  modelFingerprint?: string;
  agentName?: string;
  instructions?: string;
  maxTurns?: number;
  maxSnapshotAgeMs?: number;
}

interface RegisteredTool {
  sdkName: string;
  definition: ToolDefinition;
}

interface ApprovalState {
  toString(): string;
  getInterruptions(): RunToolApprovalItem[];
  approve(item: RunToolApprovalItem): unknown;
  reject(item: RunToolApprovalItem, options?: { message?: string }): unknown;
}

interface StreamingRunResult {
  toTextStream(): AsyncIterable<string>;
  completed: Promise<void>;
  cancelled: boolean;
  finalOutput: unknown;
  state: ApprovalState;
}

interface ToolExecutionDetails {
  signal?: AbortSignal;
  toolCall?: {
    callId?: string;
    id?: string;
  };
}

type AdapterEmitter = (
  kind: NormalizedEventKind,
  source?: "harness" | "platform" | "tool-runtime",
  payload?: Record<string, unknown>,
) => void;

function toSdkToolName(platformName: string): string {
  const normalized = platformName.replace(/[^a-zA-Z0-9_-]/g, "_");
  if (!normalized || normalized.length > 64) {
    throw new Error(`invalid_sdk_tool_name:${platformName}`);
  }
  return normalized;
}

function toSdkJsonSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const copy = structuredClone(schema);
  delete copy.$schema;
  delete copy.$id;
  if (
    copy.type !== "object" ||
    typeof copy.properties !== "object" ||
    copy.properties === null ||
    Array.isArray(copy.properties)
  ) {
    throw new Error("openai_function_tool_requires_object_schema");
  }
  const required = Array.isArray(copy.required)
    ? copy.required.filter((item): item is string => typeof item === "string")
    : [];
  const additionalProperties = typeof copy.additionalProperties === "boolean"
    ? copy.additionalProperties
    : false;
  return {
    ...copy,
    type: "object",
    properties: copy.properties,
    required,
    additionalProperties,
  };
}

function encodeToolOutcome(outcome: ToolOutcome): string {
  return JSON.stringify(outcome);
}

function getApprovalCallId(item: RunToolApprovalItem): string {
  const raw = item.rawItem as unknown as Record<string, unknown>;
  const callId = typeof raw.callId === "string"
    ? raw.callId
    : typeof raw.id === "string" ? raw.id : undefined;
  if (!callId) throw new Error("openai_approval_item_missing_tool_call_id");
  return callId;
}

function getApprovalToolName(item: RunToolApprovalItem): string {
  const raw = item.rawItem as unknown as Record<string, unknown>;
  const name = typeof item.name === "string"
    ? item.name
    : typeof item.toolName === "string"
      ? item.toolName
      : typeof raw.name === "string" ? raw.name : undefined;
  if (!name) throw new Error("openai_approval_item_missing_tool_name");
  return name;
}

function getApprovalArguments(item: RunToolApprovalItem): string {
  const raw = item.rawItem as unknown as Record<string, unknown>;
  const args = typeof item.arguments === "string"
    ? item.arguments
    : typeof raw.arguments === "string" ? raw.arguments : undefined;
  if (args === undefined) throw new Error("openai_approval_item_missing_arguments");
  return args;
}

export class OpenAIAgentsAdapter implements HarnessAdapter {
  readonly harnessId = "openai-agents";
  readonly harnessVersion = "0.25.0";
  readonly capabilities: HarnessCapabilities = {
    streaming: true,
    customTools: true,
    pauseResume: "snapshot",
    cancellation: "best-effort",
    processIsolation: "in-process",
    sessionPersistence: "none",
  };

  readonly #options: OpenAIAgentsAdapterOptions;
  readonly #activeRuns = new Map<string, AbortController>();
  #disposed = false;

  constructor(options: OpenAIAgentsAdapterOptions) {
    this.#options = options;
  }

  async start(request: HarnessRunRequest): Promise<HarnessRunResult> {
    if (this.#disposed) throw new Error("harness_disposed");
    if (request.approvalDecisions?.length) {
      throw new Error("approval_decisions_not_allowed_on_initial_run");
    }
    const agentRunId = request.context.agentRunId;
    if (this.#activeRuns.has(agentRunId)) {
      throw new Error(`agent_run_already_active:${agentRunId}`);
    }

    const controller = new AbortController();
    this.#activeRuns.set(agentRunId, controller);
    const emit = this.#createEmitter(request);

    try {
      const { agent, registered, agentDefinitionVersion } = this.#buildAgent(request, controller, emit);
      const runner = new Runner({ tracingDisabled: true });
      emit("run.started", "harness", { sdk: "@openai/agents", version: this.harnessVersion });

      const rawStream = await runner.run(agent, request.prompt, {
        signal: controller.signal,
        context: request.context,
        maxTurns: this.#options.maxTurns ?? 8,
        stream: true,
      });
      return await this.#consumeStream(
        rawStream as unknown as StreamingRunResult,
        request,
        controller,
        registered,
        agentDefinitionVersion,
        emit,
      );
    } catch (error) {
      if (controller.signal.aborted || this.#disposed) {
        const reason = String(controller.signal.reason ?? "cancelled");
        emit("run.interrupted", "harness", { reason });
        return { status: "interrupted", error: reason };
      }
      const message = error instanceof Error ? error.message : String(error);
      emit("run.failed", "harness", { error: message });
      return { status: "failed", error: message };
    } finally {
      this.#activeRuns.delete(agentRunId);
    }
  }

  async resume(
    request: HarnessRunRequest,
    snapshot: HarnessRunSnapshot,
  ): Promise<HarnessRunResult> {
    if (this.#disposed) throw new Error("harness_disposed");
    const agentRunId = request.context.agentRunId;
    if (this.#activeRuns.has(agentRunId)) {
      throw new Error(`agent_run_already_active:${agentRunId}`);
    }

    const controller = new AbortController();
    this.#activeRuns.set(agentRunId, controller);
    const emit = this.#createEmitter(request);

    try {
      const { agent, registered, agentDefinitionVersion } = this.#buildAgent(request, controller, emit);
      this.#validateSnapshot(request, snapshot, agentDefinitionVersion);

      const state = await RunState.fromString(agent, snapshot.opaqueState);
      const interruptions = state.getInterruptions();
      const currentApprovals = this.#toApprovalRequests(interruptions, registered);
      this.#assertApprovalSnapshotMatches(snapshot.pendingApprovals ?? [], currentApprovals);

      const decisions = request.approvalDecisions ?? [];
      this.#validateApprovalDecisions(decisions, currentApprovals);
      if (decisions.length === 0) {
        return {
          status: "paused",
          snapshot,
          approvalRequests: currentApprovals,
        };
      }

      const interruptionByCallId = new Map(
        interruptions.map((item) => [getApprovalCallId(item), item]),
      );
      for (const decision of decisions) {
        const interruption = interruptionByCallId.get(decision.toolCallId);
        if (!interruption) throw new Error("approval_decision_targets_unknown_interruption");

        if (decision.decision === "approve") {
          state.approve(interruption);
        } else {
          state.reject(interruption, {
            message: "The platform reviewer rejected this tool call.",
          });
        }
        emit("tool.authorization.decided", "platform", {
          toolCallId: decision.toolCallId,
          decision: decision.decision,
          approvalRef: decision.approvalRef,
        });
      }

      emit("run.resumed", "harness", {
        approvedCount: decisions.filter((item) => item.decision === "approve").length,
        rejectedCount: decisions.filter((item) => item.decision === "reject").length,
      });

      const runner = new Runner({ tracingDisabled: true });
      const rawStream = await runner.run(agent, state, {
        signal: controller.signal,
        maxTurns: this.#options.maxTurns ?? 8,
        stream: true,
      });
      return await this.#consumeStream(
        rawStream as unknown as StreamingRunResult,
        request,
        controller,
        registered,
        agentDefinitionVersion,
        emit,
      );
    } catch (error) {
      if (controller.signal.aborted || this.#disposed) {
        const reason = String(controller.signal.reason ?? "cancelled");
        emit("run.interrupted", "harness", { reason });
        return { status: "interrupted", error: reason };
      }
      const message = error instanceof Error ? error.message : String(error);
      emit("run.failed", "harness", { error: message });
      return { status: "failed", error: message };
    } finally {
      this.#activeRuns.delete(agentRunId);
    }
  }

  async cancel(agentRunId: string, reason: string): Promise<void> {
    this.#activeRuns.get(agentRunId)?.abort(reason);
  }

  async dispose(): Promise<void> {
    if (this.#disposed) return;
    this.#disposed = true;
    for (const controller of this.#activeRuns.values()) {
      controller.abort("harness_disposed");
    }
  }

  #createEmitter(request: HarnessRunRequest) {
    return (
      kind: NormalizedEventKind,
      source: "harness" | "platform" | "tool-runtime" = "harness",
      payload?: Record<string, unknown>,
    ) => request.emit({
      agentRunId: request.context.agentRunId,
      taskRunId: request.context.taskRunId,
      harnessId: this.harnessId,
      harnessVersion: this.harnessVersion,
      correlationId: request.context.agentRunId,
      source,
      kind,
      payload,
    });
  }

  #buildAgent(
    request: HarnessRunRequest,
    controller: AbortController,
    emit: AdapterEmitter,
  ) {
    const registered: RegisteredTool[] = [];
    const seen = new Map<string, string>();

    const sdkTools = request.tools.map((definition) => {
      if (definition.inputSchema.type !== "object") {
        throw new Error(`tool_schema_root_must_be_object:${definition.name}`);
      }
      const sdkName = toSdkToolName(definition.name);
      const previous = seen.get(sdkName);
      if (previous) throw new Error(`tool_name_collision:${previous}:${definition.name}`);
      seen.set(sdkName, definition.name);
      registered.push({ sdkName, definition });

      return tool({
        name: sdkName,
        description: definition.description,
        // The SDK accepts raw JSON Schema at runtime, but its non-strict schema type
        // is not exported from the public package entrypoint. Runtime validation above
        // keeps this boundary explicit; the cast is isolated to this SDK adapter.
        parameters: toSdkJsonSchema(definition.inputSchema) as never,
        strict: false,
        needsApproval: definition.risk === "R2" ||
          definition.risk === "R3" ||
          definition.risk === "R4",
        execute: async (input: unknown, _runContext, details) => {
          const executionDetails = details as unknown as ToolExecutionDetails | undefined;
          const toolCallId = executionDetails?.toolCall?.callId ??
            executionDetails?.toolCall?.id;
          if (!toolCallId) throw new Error("openai_tool_call_missing_id");
          const decision = request.approvalDecisions?.find(
            (item) => item.toolCallId === toolCallId,
          );
          const invocationContext: ToolCallContext = {
            ...request.context,
            ...(toolCallId ? { toolCallId } : {}),
            ...(decision?.approvalRef ? { approvalRef: decision.approvalRef } : {}),
            ...(decision?.planHash ? { planHash: decision.planHash } : {}),
            ...(decision?.workspaceRevision
              ? { workspaceRevision: decision.workspaceRevision }
              : {}),
          };

          if (decision?.decision !== "approve") {
            emit("tool.proposed", "harness", {
              toolCallId,
              toolName: definition.name,
              risk: definition.risk,
            });
          }
          emit("tool.started", "harness", {
            toolCallId,
            toolName: definition.name,
          });

          let outcome: ToolOutcome;
          try {
            outcome = await request.toolInvoker.invoke(
              invocationContext,
              definition.name,
              input,
              executionDetails?.signal ?? controller.signal,
            );
          } catch (error) {
            emit("tool.failed", "harness", {
              toolCallId,
              toolName: definition.name,
              status: "unknown",
              reason: "tool_invoker_threw",
            });
            controller.abort("tool_runtime_invocation_outcome_unknown");
            throw error;
          }

          emit(
            outcome.status === "succeeded" ? "tool.completed" : "tool.failed",
            "tool-runtime",
            {
              toolCallId,
              toolName: definition.name,
              operationId: outcome.operationId,
              status: outcome.status,
              reason: outcome.status === "succeeded" ? undefined : outcome.reason,
            },
          );
          return encodeToolOutcome(outcome);
        },
      });
    });

    const agentName = this.#options.agentName ?? "PlatformAgent";
    const instructions = this.#options.instructions ??
      "Use only the explicitly provided platform tools. Never attempt an alternate execution path. If a tool returns status unknown, do not retry it; report that reconciliation is required. Rejected tool calls must be explained without attempting another execution path.";
    const agent = new Agent({
      name: agentName,
      instructions,
      model: this.#options.model,
      tools: sdkTools,
    });

    const modelObject = this.#options.model as unknown as {
      modelName?: string;
      name?: string;
      constructor?: { name?: string };
    } | undefined;
    const modelFingerprint = this.#options.modelFingerprint ??
      modelObject?.modelName ??
      modelObject?.name ??
      modelObject?.constructor?.name ??
      "default-model";

    const agentDefinitionVersion = createHash("sha256")
      .update(JSON.stringify({
        harnessVersion: this.harnessVersion,
        agentName,
        instructions,
        modelFingerprint,
        maxTurns: this.#options.maxTurns ?? 8,
        tools: registered
          .map(({ sdkName, definition }) => ({
            sdkName,
            platformName: definition.name,
            risk: definition.risk,
            description: definition.description,
            inputSchema: definition.inputSchema,
          }))
          .sort((left, right) => left.sdkName.localeCompare(right.sdkName)),
      }))
      .digest("hex");

    return { agent, registered, agentDefinitionVersion };
  }

  async #consumeStream(
    stream: StreamingRunResult,
    request: HarnessRunRequest,
    controller: AbortController,
    registered: RegisteredTool[],
    agentDefinitionVersion: string,
    emit: AdapterEmitter,
  ): Promise<HarnessRunResult> {
    emit("model.requested", "harness", { attempt: 1 });
    for await (const delta of stream.toTextStream()) {
      if (typeof delta === "string" && delta.length > 0) {
        emit("model.delta", "harness", { delta });
      }
    }
    await stream.completed;

    if (controller.signal.aborted || stream.cancelled) {
      const reason = String(controller.signal.reason ?? "model_stream_cancelled");
      emit("run.interrupted", "harness", { reason });
      return { status: "interrupted", error: reason };
    }

    const interruptions = stream.state.getInterruptions();
    if (interruptions.length > 0) {
      const approvalRequests = this.#toApprovalRequests(interruptions, registered);
      const snapshot: HarnessRunSnapshot = {
        harnessId: this.harnessId,
        harnessVersion: this.harnessVersion,
        agentRunId: request.context.agentRunId,
        taskRunId: request.context.taskRunId,
        projectId: request.context.projectId,
        workspaceId: request.context.workspaceId,
        agentDefinitionVersion,
        opaqueState: stream.state.toString(),
        createdAt: new Date().toISOString(),
        pendingApprovals: approvalRequests,
      };
      if (snapshot.opaqueState.length > 2_000_000) {
        throw new Error("openai_run_state_snapshot_exceeds_size_limit");
      }

      for (const approval of approvalRequests) {
        emit("tool.proposed", "harness", {
          toolCallId: approval.toolCallId,
          toolName: approval.toolName,
          risk: approval.risk,
          arguments: approval.arguments,
        });
      }
      emit("run.paused", "harness", {
        reason: "tool_approval_required",
        pendingApprovalCount: approvalRequests.length,
      });
      return {
        status: "paused",
        snapshot,
        approvalRequests,
      };
    }

    const output = typeof stream.finalOutput === "string"
      ? stream.finalOutput
      : stream.finalOutput === undefined
        ? undefined
        : JSON.stringify(stream.finalOutput);
    emit("run.completed", "harness", { outputAvailable: output !== undefined });
    return { status: "completed", output };
  }

  #toApprovalRequests(
    interruptions: RunToolApprovalItem[],
    registered: RegisteredTool[],
  ): HarnessApprovalRequest[] {
    const bySdkName = new Map(registered.map((item) => [item.sdkName, item]));
    return interruptions.map((item) => {
      const sdkName = getApprovalToolName(item);
      const entry = bySdkName.get(sdkName);
      if (!entry) throw new Error(`approval_for_unregistered_tool:${sdkName}`);
      return {
        toolCallId: getApprovalCallId(item),
        toolName: entry.definition.name,
        arguments: getApprovalArguments(item),
        risk: entry.definition.risk,
      };
    });
  }

  #validateSnapshot(
    request: HarnessRunRequest,
    snapshot: HarnessRunSnapshot,
    agentDefinitionVersion: string,
  ): void {
    if (
      snapshot.harnessId !== this.harnessId ||
      snapshot.harnessVersion !== this.harnessVersion ||
      snapshot.agentRunId !== request.context.agentRunId ||
      snapshot.taskRunId !== request.context.taskRunId ||
      snapshot.projectId !== request.context.projectId ||
      snapshot.workspaceId !== request.context.workspaceId
    ) {
      throw new Error("openai_run_state_snapshot_ownership_mismatch");
    }
    if (snapshot.agentDefinitionVersion !== agentDefinitionVersion) {
      throw new Error("openai_run_state_agent_definition_changed");
    }
    if (typeof snapshot.opaqueState !== "string" || snapshot.opaqueState.length === 0) {
      throw new Error("openai_run_state_snapshot_missing");
    }
    const createdAt = Date.parse(snapshot.createdAt);
    const ageMs = Date.now() - createdAt;
    if (
      !Number.isFinite(createdAt) ||
      ageMs < -60_000 ||
      ageMs > (this.#options.maxSnapshotAgeMs ?? 24 * 60 * 60 * 1000)
    ) {
      throw new Error("openai_run_state_snapshot_expired_or_invalid");
    }
    if (!Array.isArray(snapshot.pendingApprovals)) {
      throw new Error("openai_run_state_pending_approvals_missing");
    }
  }

  #assertApprovalSnapshotMatches(
    expected: HarnessApprovalRequest[],
    actual: HarnessApprovalRequest[],
  ): void {
    const normalize = (items: HarnessApprovalRequest[]) => items
      .map((item) => ({
        toolCallId: item.toolCallId,
        toolName: item.toolName,
        arguments: item.arguments,
        risk: item.risk,
      }))
      .sort((left, right) => left.toolCallId.localeCompare(right.toolCallId));
    if (JSON.stringify(normalize(expected)) !== JSON.stringify(normalize(actual))) {
      throw new Error("openai_run_state_pending_approvals_mismatch");
    }
  }

  #validateApprovalDecisions(
    decisions: HarnessApprovalDecision[],
    pending: HarnessApprovalRequest[],
  ): void {
    if (decisions.length !== pending.length) {
      throw new Error("approval_decisions_must_cover_all_pending_calls");
    }
    const pendingIds = new Set(pending.map((item) => item.toolCallId));
    const seen = new Set<string>();
    for (const decision of decisions) {
      if (!pendingIds.has(decision.toolCallId)) {
        throw new Error("approval_decision_targets_unknown_tool_call");
      }
      if (seen.has(decision.toolCallId)) {
        throw new Error("duplicate_approval_decision");
      }
      seen.add(decision.toolCallId);
      if (decision.decision === "approve" && !decision.approvalRef?.trim()) {
        throw new Error("approval_reference_required_for_approval");
      }
    }
  }
}
