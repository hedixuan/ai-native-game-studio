import { Agent, Runner, tool } from "@openai/agents";
import type { Model } from "@openai/agents";
import type {
  HarnessAdapter,
  HarnessCapabilities,
  HarnessRunRequest,
  HarnessRunResult,
  NormalizedEventKind,
  ToolDefinition,
  ToolOutcome,
} from "./contracts.ts";

export interface OpenAIAgentsAdapterOptions {
  /** Inject a Model for deterministic tests or a separately configured provider. */
  model?: Model;
  maxTurns?: number;
  agentName?: string;
  instructions?: string;
}

interface RegisteredTool {
  sdkName: string;
  definition: ToolDefinition;
}

function toSdkToolName(platformName: string): string {
  const normalized = platformName.replace(/[^a-zA-Z0-9_-]/g, "_");
  if (!normalized || normalized.length > 64 || !/^[a-zA-Z0-9_-]+$/.test(normalized)) {
    throw new Error(`invalid_platform_tool_name:${platformName}`);
  }
  return normalized;
}

type OpenAIFunctionParameterSchema = {
  type: "object";
  properties: Record<string, Record<string, any>>;
  required: string[];
  additionalProperties: false;
};

function toSdkJsonSchema(schema: ToolDefinition["inputSchema"]): OpenAIFunctionParameterSchema {
  const normalized = structuredClone(schema) as Record<string, unknown>;
  // Draft metadata is useful in platform contracts but is not part of the
  // model-facing function parameter schema.
  delete normalized.$schema;
  delete normalized.$id;

  const properties = normalized.properties;
  if (typeof properties !== "object" || properties === null || Array.isArray(properties)) {
    throw new Error("openai_tool_schema_requires_properties_object");
  }
  const propertyNames = Object.keys(properties);
  const required = normalized.required;
  if (!Array.isArray(required) || !required.every((item) => typeof item === "string")) {
    throw new Error("openai_tool_schema_requires_required_array");
  }
  if (propertyNames.some((name) => !required.includes(name))) {
    throw new Error("openai_strict_schema_requires_all_properties_required");
  }
  if (normalized.additionalProperties !== false) {
    throw new Error("openai_strict_schema_requires_additional_properties_false");
  }

  return normalized as OpenAIFunctionParameterSchema;
}

function encodeToolOutcome(outcome: ToolOutcome): string {
  let encoded: string;
  try {
    encoded = JSON.stringify(outcome) ?? JSON.stringify({
      status: outcome.status,
      operationId: outcome.operationId,
      reason: "tool_outcome_not_json_serializable",
    });
  } catch {
    encoded = JSON.stringify({
      status: outcome.status,
      operationId: outcome.operationId,
      reason: "tool_outcome_not_json_serializable",
    });
  }
  return encoded.length <= 32_768
    ? encoded
    : JSON.stringify({
        status: outcome.status,
        operationId: outcome.operationId,
        reason: "tool_outcome_exceeded_32768_characters",
      });
}

/**
 * Minimal OpenAI Agents SDK adapter.
 *
 * The SDK receives only explicitly supplied Function Tools. Every execute
 * callback delegates to the platform ToolInvoker; no SDK hosted tools, MCP
 * servers, shell, filesystem, network, or sandbox capabilities are installed.
 */
export class OpenAIAgentsAdapter implements HarnessAdapter {
  readonly harnessId = "openai-agents";
  readonly harnessVersion = "0.25.0";
  readonly capabilities: HarnessCapabilities = {
    streaming: true,
    customTools: true,
    pauseResume: "unsupported",
    cancellation: "best-effort",
    processIsolation: "in-process",
    sessionPersistence: "none",
  };

  readonly #options: OpenAIAgentsAdapterOptions;
  readonly #activeRuns = new Map<string, AbortController>();
  #disposed = false;

  constructor(options: OpenAIAgentsAdapterOptions = {}) {
    this.#options = options;
    if (options.maxTurns !== undefined &&
      (!Number.isSafeInteger(options.maxTurns) || options.maxTurns < 1)) {
      throw new RangeError("maxTurns_must_be_a_positive_safe_integer");
    }
  }

  async start(request: HarnessRunRequest): Promise<HarnessRunResult> {
    if (this.#disposed) throw new Error("harness_disposed");
    const agentRunId = request.context.agentRunId;
    if (this.#activeRuns.has(agentRunId)) {
      throw new Error(`agent_run_already_active:${agentRunId}`);
    }

    const controller = new AbortController();
    this.#activeRuns.set(agentRunId, controller);

    const emit = (
      kind: NormalizedEventKind,
      source: "harness" | "tool-runtime" = "harness",
      payload?: Record<string, unknown>,
    ) => request.emit({
      agentRunId,
      taskRunId: request.context.taskRunId,
      harnessId: this.harnessId,
      harnessVersion: this.harnessVersion,
      correlationId: agentRunId,
      source,
      kind,
      payload,
    });

    try {
      const registered = this.#registerTools(request);
      const sdkTools = registered.map(({ sdkName, definition }) => tool({
        name: sdkName,
        description: definition.description,
        parameters: toSdkJsonSchema(definition.inputSchema),
        strict: true,
        execute: async (input: unknown) => {
          emit("tool.proposed", "harness", {
            platformToolName: definition.name,
            sdkToolName: sdkName,
            inputPresent: input !== undefined,
          });
          emit("tool.started", "harness", {
            platformToolName: definition.name,
            sdkToolName: sdkName,
          });

          let outcome: ToolOutcome;
          try {
            outcome = await request.toolInvoker.invoke(
              request.context,
              definition.name,
              input,
              controller.signal,
            );
          } catch (error) {
            // A thrown ToolInvoker call has an unknown side-effect outcome.
            // Abort the whole AgentRun so the model cannot blindly retry it.
            controller.abort("tool_runtime_invocation_outcome_unknown");
            emit("tool.failed", "harness", {
              platformToolName: definition.name,
              sdkToolName: sdkName,
              status: "unknown",
              reason: "tool_invoker_threw",
            });
            throw error;
          }

          emit(
            outcome.status === "succeeded" ? "tool.completed" : "tool.failed",
            "tool-runtime",
            {
              platformToolName: definition.name,
              sdkToolName: sdkName,
              operationId: outcome.operationId,
              status: outcome.status,
              reason: outcome.status === "succeeded" ? undefined : outcome.reason,
            },
          );
          return encodeToolOutcome(outcome);
        },
      }));

      const agent = new Agent({
        name: this.#options.agentName ?? "Platform Agent",
        instructions: this.#options.instructions ??
          [
            "You are an agent running inside a centrally governed game development platform.",
            "Use only the explicitly provided platform tools.",
            "Tool execution is authorized and performed by the platform, not by you.",
            "If a tool returns status unknown, do not retry it; report that the operation requires reconciliation.",
            "If a tool returns rejected or failed, explain the result instead of attempting an alternate execution path.",
          ].join(" "),
        tools: sdkTools,
        ...(this.#options.model ? { model: this.#options.model } : {}),
      });

      const runner = new Runner({ tracingDisabled: true });
      emit("run.started", "harness", {
        sdk: "@openai/agents",
        sdkVersion: this.harnessVersion,
        toolCount: sdkTools.length,
      });

      const stream = await runner.run(agent, request.prompt, {
        signal: controller.signal,
        maxTurns: this.#options.maxTurns ?? 8,
        stream: true,
      });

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
      if (stream.interruptions.length > 0) {
        emit("run.interrupted", "harness", {
          reason: "openai_stream_has_unsupported_interruptions",
          interruptionCount: stream.interruptions.length,
        });
        return { status: "interrupted", error: "openai_stream_has_unsupported_interruptions" };
      }

      const output = typeof stream.finalOutput === "string"
        ? stream.finalOutput
        : stream.finalOutput === undefined
          ? undefined
          : JSON.stringify(stream.finalOutput);

      emit("run.completed", "harness", {
        outputAvailable: output !== undefined,
      });
      return { status: "completed", output };
    } catch (error) {
      if (controller.signal.aborted) {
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

  #registerTools(request: HarnessRunRequest): RegisteredTool[] {
    const sdkNames = new Map<string, string>();
    const registered: RegisteredTool[] = [];

    for (const definition of request.tools) {
      if (definition.inputSchema.type !== "object") {
        throw new Error(`tool_schema_root_must_be_object:${definition.name}`);
      }
      const sdkName = toSdkToolName(definition.name);
      const previous = sdkNames.get(sdkName);
      if (previous) {
        throw new Error(`tool_name_collision:${previous}:${definition.name}`);
      }
      sdkNames.set(sdkName, definition.name);
      registered.push({ sdkName, definition });
    }
    return registered;
  }
}
