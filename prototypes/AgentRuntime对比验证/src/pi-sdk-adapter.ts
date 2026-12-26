import {
  createAgentSession,
  createExtensionRuntime,
  defineTool,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import type {
  LoadExtensionsResult,
  ResourceLoader,
  ToolDefinition as PiToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type { Api, Model } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import type {
  HarnessAdapter,
  HarnessCapabilities,
  HarnessRunRequest,
  HarnessRunResult,
  NormalizedEventKind,
  ToolDefinition,
  ToolOutcome,
} from "./contracts.ts";

export interface PiSdkAdapterOptions {
  model: Model<Api>;
  /** Platform-owned model/auth runtime; the adapter never reads user-global credentials. */
  modelRuntime: ModelRuntime;
  /** Host-controlled directory; never fall back to the user's global Pi directory. */
  agentDir: string;
  /** Resolve the local project workspace associated with a platform Workspace ID. */
  resolveWorkspacePath(workspaceId: string): string;
  thinkingLevel?: "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
  agentName?: string;
}

interface ActiveRun {
  session?: Awaited<ReturnType<typeof createAgentSession>>["session"];
  cancelReason?: string;
  unknownToolFailure: boolean;
}

function toPiToolName(platformName: string): string {
  const normalized = platformName.replace(/[^a-zA-Z0-9_-]/g, "_");
  if (!normalized || normalized.length > 64) {
    throw new Error(`invalid_pi_tool_name:${platformName}`);
  }
  return normalized;
}

function encodeOutcome(outcome: ToolOutcome): string {
  try {
    return JSON.stringify(outcome) ?? JSON.stringify({
      status: outcome.status,
      operationId: outcome.operationId,
      reason: "tool_outcome_not_json_serializable",
    });
  } catch {
    return JSON.stringify({
      status: outcome.status,
      operationId: outcome.operationId,
      reason: "tool_outcome_not_json_serializable",
    });
  }
}

/**
 * Resource loader that deliberately performs no filesystem discovery.
 *
 * Pi's default loader can discover and execute extensions from the project and
 * user directories. This loader exposes no extensions, skills, prompts, themes,
 * context files, or extra system prompts.
 */
export class EmptyPiResourceLoader implements ResourceLoader {
  readonly #extensions: LoadExtensionsResult = {
    extensions: [],
    errors: [],
    warnings: [],
    runtime: createExtensionRuntime(),
  };

  getExtensions(): LoadExtensionsResult {
    return this.#extensions;
  }

  getSkills() {
    return { skills: [], diagnostics: [] };
  }

  getPrompts() {
    return { prompts: [], diagnostics: [] };
  }

  getThemes() {
    return { themes: [], diagnostics: [] };
  }

  getAgentsFiles() {
    return { agentsFiles: [] };
  }

  getSystemPrompt(): undefined {
    return undefined;
  }

  getSystemPromptSource(): undefined {
    return undefined;
  }

  getAppendSystemPrompt(): string[] {
    return [
      "Use only the explicitly provided platform tools.",
      "Tool execution is authorized and performed by the platform, not by you.",
      "If a tool returns status unknown, do not retry it; report that reconciliation is required.",
      "If a tool returns rejected or failed, explain the result without attempting another execution path.",
    ];
  }

  getAppendSystemPromptSources(): Array<{ path: string }> {
    return [];
  }

  extendResources(): void {
    // Intentionally ignored: this adapter does not permit runtime resource discovery.
  }

  async reload(): Promise<void> {
    // Intentionally empty: no project or user resources are loaded.
  }
}

export class PiSdkAdapter implements HarnessAdapter {
  readonly harnessId = "pi-sdk";
  readonly harnessVersion = "1.11.0";
  readonly capabilities: HarnessCapabilities = {
    streaming: true,
    customTools: true,
    pauseResume: "unsupported",
    cancellation: "best-effort",
    processIsolation: "in-process",
    sessionPersistence: "none",
  };

  readonly #options: PiSdkAdapterOptions;
  readonly #activeRuns = new Map<string, ActiveRun>();
  #disposed = false;

  constructor(options: PiSdkAdapterOptions) {
    this.#options = options;
    if (!options.agentDir.trim()) throw new Error("pi_agent_dir_required");
  }

  async start(request: HarnessRunRequest): Promise<HarnessRunResult> {
    if (this.#disposed) throw new Error("harness_disposed");
    const agentRunId = request.context.agentRunId;
    if (this.#activeRuns.has(agentRunId)) {
      throw new Error(`agent_run_already_active:${agentRunId}`);
    }

    const active: ActiveRun = { unknownToolFailure: false };
    this.#activeRuns.set(agentRunId, active);
    let unsubscribe: (() => void) | undefined;
    let sessionDisposed = false;
    const outcomesByCallId = new Map<string, ToolOutcome>();
    let lowLevelRunCount = 0;
    let settledAborted = false;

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

    const disposeSession = async () => {
      if (sessionDisposed || !active.session) return;
      sessionDisposed = true;
      const session = active.session;
      active.session = undefined;
      await session.dispose();
    };

    try {
      const cwd = this.#options.resolveWorkspacePath(request.context.workspaceId);
      if (!cwd.trim()) throw new Error("pi_workspace_path_required");

      const tools = this.#createTools(request, active, outcomesByCallId, emit);
      const { session } = await createAgentSession({
        cwd,
        agentDir: this.#options.agentDir,
        model: this.#options.model,
        modelRuntime: this.#options.modelRuntime,
        settingsManager: SettingsManager.inMemory(),
        thinkingLevel: this.#options.thinkingLevel ?? "medium",
        noTools: "builtin",
        customTools: tools,
        resourceLoader: new EmptyPiResourceLoader(),
        sessionManager: SessionManager.inMemory(),
      });
      active.session = session;

      const expectedNames = tools.map((item) => item.name).sort();
      const activeNames = session.getActiveToolNames().slice().sort();
      if (
        activeNames.length !== expectedNames.length ||
        activeNames.some((name, index) => name !== expectedNames[index])
      ) {
        throw new Error(
          `pi_tool_allowlist_mismatch:expected=${expectedNames.join(",")}:actual=${activeNames.join(",")}`,
        );
      }

      if (active.cancelReason || this.#disposed) {
        await session.abort();
        return {
          status: "interrupted",
          error: active.cancelReason ?? "harness_disposed",
        };
      }

      unsubscribe = session.subscribe((event) => {
        const raw = event as unknown as Record<string, unknown>;
        switch (raw.type) {
          case "agent_start":
            lowLevelRunCount += 1;
            if (lowLevelRunCount > 1) {
              emit("model.requested", "harness", { attempt: lowLevelRunCount });
            }
            break;
          case "agent_settled":
            settledAborted = raw.aborted === true;
            break;
          case "message_update": {
            const update = raw.assistantMessageEvent as Record<string, unknown> | undefined;
            if (update?.type === "text_delta" && typeof update.delta === "string") {
              emit("model.delta", "harness", { delta: update.delta });
            }
            break;
          }
          case "tool_execution_start":
            emit("tool.proposed", "harness", {
              toolCallId: raw.toolCallId,
              toolName: raw.toolName,
            });
            break;
          case "tool_execution_end": {
            const toolCallId = typeof raw.toolCallId === "string" ? raw.toolCallId : undefined;
            const outcome = toolCallId ? outcomesByCallId.get(toolCallId) : undefined;
            if (toolCallId) outcomesByCallId.delete(toolCallId);
            if (outcome) {
              emit(
                outcome.status === "succeeded" ? "tool.completed" : "tool.failed",
                "tool-runtime",
                {
                  toolCallId,
                  toolName: raw.toolName,
                  operationId: outcome.operationId,
                  status: outcome.status,
                  reason: outcome.status === "succeeded" ? undefined : outcome.reason,
                },
              );
            } else if (raw.isError === true) {
              emit("tool.failed", "harness", {
                toolCallId,
                toolName: raw.toolName,
                status: "failed",
                reason: "pi_tool_validation_or_execution_failed_before_platform_outcome",
              });
            }
            break;
          }
        }
      });

      emit("run.started", "harness", {
        sdk: "@earendil-works/pi-coding-agent",
        sdkVersion: this.harnessVersion,
        toolCount: tools.length,
      });

      await session.prompt(request.prompt);

      if (active.unknownToolFailure) {
        return {
          status: "interrupted",
          error: "tool_runtime_invocation_outcome_unknown",
        };
      }
      if (active.cancelReason || settledAborted || this.#disposed) {
        return {
          status: "interrupted",
          error: active.cancelReason ?? "pi_agent_run_aborted",
        };
      }

      const output = session.getLastAssistantText();
      emit("run.completed", "harness", { outputAvailable: typeof output === "string" && output.length > 0 });
      return { status: "completed", output };
    } catch (error) {
      if (active.unknownToolFailure) {
        emit("run.interrupted", "harness", {
          reason: "tool_runtime_invocation_outcome_unknown",
        });
        return {
          status: "interrupted",
          error: "tool_runtime_invocation_outcome_unknown",
        };
      }
      if (active.cancelReason || this.#disposed) {
        const reason = active.cancelReason ?? "harness_disposed";
        emit("run.interrupted", "harness", { reason });
        return { status: "interrupted", error: reason };
      }
      const message = error instanceof Error ? error.message : String(error);
      emit("run.failed", "harness", { error: message });
      return { status: "failed", error: message };
    } finally {
      unsubscribe?.();
      await disposeSession().catch(() => undefined);
      this.#activeRuns.delete(agentRunId);
    }
  }

  async cancel(agentRunId: string, reason: string): Promise<void> {
    const active = this.#activeRuns.get(agentRunId);
    if (!active) return;
    active.cancelReason = reason;
    if (active.session) await active.session.abort();
  }

  async dispose(): Promise<void> {
    if (this.#disposed) return;
    this.#disposed = true;
    const sessions = [...this.#activeRuns.values()]
      .map((active) => active.session)
      .filter((session): session is NonNullable<ActiveRun["session"]> => session !== undefined);
    await Promise.allSettled(sessions.map((session) => session.dispose()));
  }

  #createTools(
    request: HarnessRunRequest,
    active: ActiveRun,
    outcomesByCallId: Map<string, ToolOutcome>,
    emit: (
      kind: NormalizedEventKind,
      source?: "harness" | "tool-runtime",
      payload?: Record<string, unknown>,
    ) => void,
  ): PiToolDefinition[] {
    const seen = new Map<string, string>();
    return request.tools.map((definition) => {
      if (definition.inputSchema.type !== "object") {
        throw new Error(`pi_tool_schema_root_must_be_object:${definition.name}`);
      }
      const name = toPiToolName(definition.name);
      const previous = seen.get(name);
      if (previous) throw new Error(`pi_tool_name_collision:${previous}:${definition.name}`);
      seen.set(name, definition.name);

      const schema = structuredClone(definition.inputSchema) as Record<string, unknown>;
      delete schema.$schema;
      delete schema.$id;
      const parameters = Type.Unsafe<Record<string, unknown>>(schema);

      const piTool = defineTool({
        name,
        label: definition.name,
        description: definition.description,
        promptSnippet: definition.description,
        parameters,
        async execute(toolCallId, input, signal) {
          emit("tool.started", "harness", {
            platformToolName: definition.name,
            toolCallId,
          });

          if (signal?.aborted) {
            throw new Error("pi_tool_execution_aborted_before_platform_dispatch");
          }

          try {
            const outcome = await request.toolInvoker.invoke(
              request.context,
              definition.name,
              input,
              signal,
            );
            outcomesByCallId.set(toolCallId, outcome);
            return {
              content: [{ type: "text" as const, text: encodeOutcome(outcome) }],
              details: {
                status: outcome.status,
                operationId: outcome.operationId,
              },
            };
          } catch (error) {
            active.unknownToolFailure = true;
            active.cancelReason = "tool_runtime_invocation_outcome_unknown";
            const session = active.session;
            if (session) void session.abort().catch(() => undefined);
            throw error;
          }
        },
      });
      return piTool;
    });
  }
}
