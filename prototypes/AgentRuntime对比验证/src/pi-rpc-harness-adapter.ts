import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  HarnessAdapter,
  HarnessCapabilities,
  HarnessRunRequest,
  HarnessRunResult,
  NormalizedEventKind,
  ToolDefinition,
  ToolOutcome,
} from "./contracts.ts";
import { PiRpcProcessClient } from "./pi-rpc-process-client.ts";
import { PiRpcToolBridge } from "./pi-rpc-tool-bridge.ts";

const PLATFORM_TOOLS_EXTENSION_SHA256 =
  "ce6b60f28e7d836edcba7d65adab9560aa79dc53bddaa61cf476c6f3b688b1b6";

export interface PiRpcHarnessAdapterOptions {
  /** Absolute path to the pinned Pi CLI JavaScript entrypoint. */
  cliPath: string;
  /** Host-controlled config directory; never use the user's global Pi directory. */
  agentDir: string;
  provider: string;
  modelId: string;
  /** Explicit allowlisted environment. Never inherit process.env implicitly. */
  env: NodeJS.ProcessEnv;
  resolveWorkspacePath(workspaceId: string): string;
  thinkingLevel?: "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
  extensionPath?: string;
  startupTimeoutMs?: number;
  commandTimeoutMs?: number;
  settleTimeoutMs?: number;
  shutdownTimeoutMs?: number;
}

interface ActiveRpcRun {
  client?: PiRpcProcessClient;
  bridge?: PiRpcToolBridge;
  cancelReason?: string;
  fatalError?: Error;
}

interface ToolManifestEntry {
  sdkName: string;
  platformName: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

function toRpcToolName(platformName: string): string {
  const normalized = platformName.replace(/[^a-zA-Z0-9_-]/g, "_");
  if (!normalized || normalized.length > 64) {
    throw new Error(`invalid_pi_rpc_tool_name:${platformName}`);
  }
  return normalized;
}

function createManifest(tools: ToolDefinition[]): ToolManifestEntry[] {
  const seen = new Map<string, string>();
  return tools.map((tool) => {
    if (tool.inputSchema.type !== "object") {
      throw new Error(`pi_rpc_tool_schema_root_must_be_object:${tool.name}`);
    }
    const sdkName = toRpcToolName(tool.name);
    const previous = seen.get(sdkName);
    if (previous) throw new Error(`pi_rpc_tool_name_collision:${previous}:${tool.name}`);
    seen.set(sdkName, tool.name);

    const inputSchema = structuredClone(tool.inputSchema) as Record<string, unknown>;
    delete inputSchema.$schema;
    delete inputSchema.$id;
    return {
      sdkName,
      platformName: tool.name,
      description: tool.description,
      inputSchema,
    };
  });
}

export function buildPiRpcCliArgs(input: {
  agentDir: string;
  provider: string;
  modelId: string;
  thinkingLevel: string;
  extensionPath: string;
  toolNames: string[];
}): string[] {
  const args = [
    "--mode", "rpc",
    "--no-session",
    "--agent-dir", input.agentDir,
    "--no-approve",
    "--no-builtin-tools",
    "--no-extensions",
    "--no-mcp",
    "--no-skills",
    "--no-prompt-templates",
    "--no-themes",
    "--no-context-files",
    "--append-system-prompt",
    "Use only the explicitly provided platform tools. If a tool returns status unknown, do not retry it; report that reconciliation is required. If a tool returns rejected or failed, explain the result without attempting another execution path.",
    "--provider", input.provider,
    "--model", input.modelId,
    "--thinking", input.thinkingLevel,
  ];

  if (input.toolNames.length > 0) {
    args.push("--extension", input.extensionPath);
    args.push("--tools", input.toolNames.join(","));
  }
  return args;
}

async function waitForBridgeReady(
  promise: Promise<void>,
  timeoutMs: number,
): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("pi_rpc_platform_tools_ready_timeout")), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function getFatalError(active: ActiveRpcRun): Error | undefined {
  return active.fatalError;
}

function extractAssistantText(event: Record<string, unknown>): string | undefined {
  if (event.type !== "message_end" || !event.message || typeof event.message !== "object") {
    return undefined;
  }
  const message = event.message as { role?: unknown; content?: unknown };
  if (message.role !== "assistant" || !Array.isArray(message.content)) return undefined;

  const text = message.content
    .filter((item): item is { type: "text"; text: string } =>
      typeof item === "object" &&
      item !== null &&
      (item as { type?: unknown }).type === "text" &&
      typeof (item as { text?: unknown }).text === "string",
    )
    .map((item) => item.text)
    .join("");
  return text || undefined;
}

export class PiRpcHarnessAdapter implements HarnessAdapter {
  readonly harnessId = "pi-rpc";
  readonly harnessVersion = "1.11.0";
  readonly capabilities: HarnessCapabilities = {
    streaming: true,
    customTools: true,
    pauseResume: "unsupported",
    cancellation: "best-effort",
    processIsolation: "child-process",
    sessionPersistence: "none",
  };

  readonly #options: PiRpcHarnessAdapterOptions;
  readonly #activeRuns = new Map<string, ActiveRpcRun>();
  #disposed = false;

  constructor(options: PiRpcHarnessAdapterOptions) {
    this.#options = options;
    for (const [key, value] of [
      ["cliPath", options.cliPath],
      ["agentDir", options.agentDir],
      ["provider", options.provider],
      ["modelId", options.modelId],
    ] as const) {
      if (!value.trim()) throw new Error(`pi_rpc_${key}_required`);
    }
    if (!isAbsolute(options.cliPath)) throw new Error("pi_rpc_cli_path_must_be_absolute");
    if (!isAbsolute(options.agentDir)) throw new Error("pi_rpc_agent_dir_must_be_absolute");
    if (!options.resolveWorkspacePath) throw new Error("pi_rpc_workspace_resolver_required");
  }

  async start(request: HarnessRunRequest): Promise<HarnessRunResult> {
    if (this.#disposed) throw new Error("harness_disposed");
    const agentRunId = request.context.agentRunId;
    if (this.#activeRuns.has(agentRunId)) {
      throw new Error(`agent_run_already_active:${agentRunId}`);
    }

    const active: ActiveRpcRun = {};
    this.#activeRuns.set(agentRunId, active);
    let unsubscribe: (() => void) | undefined;
    let unsubscribeReady: (() => void) | undefined;
    let rejectBridgeReady!: (error: Error) => void;
    let bridgeDisposed = false;
    const outcomesByCallId = new Set<string>();
    let modelAttempt = 0;
    let lastAssistantText: string | undefined;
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

    try {
      const cwd = this.#options.resolveWorkspacePath(request.context.workspaceId);
      if (!isAbsolute(cwd)) throw new Error("pi_rpc_workspace_path_must_be_absolute");

      const extensionPath = this.#options.extensionPath ??
        fileURLToPath(new URL("../extensions/platform-tools.js", import.meta.url));
      const manifest = createManifest(request.tools);
      const manifestJson = JSON.stringify(manifest);
      if (Buffer.byteLength(manifestJson, "utf8") > 16_000) {
        throw new Error("pi_rpc_tool_manifest_exceeds_environment_limit");
      }

      if (manifest.length > 0) {
        const extensionSource = (await readFile(extensionPath, "utf8")).replace(/\r\n/g, "\n");
        const actualHash = createHash("sha256").update(extensionSource, "utf8").digest("hex");
        if (actualHash !== PLATFORM_TOOLS_EXTENSION_SHA256) {
          throw new Error("pi_rpc_platform_tools_extension_hash_mismatch");
        }
      }

      const args = buildPiRpcCliArgs({
        agentDir: this.#options.agentDir,
        provider: this.#options.provider,
        modelId: this.#options.modelId,
        thinkingLevel: this.#options.thinkingLevel ?? "medium",
        extensionPath,
        toolNames: manifest.map((entry) => entry.sdkName),
      });

      const env: NodeJS.ProcessEnv = {
        ...this.#options.env,
        PLATFORM_TOOL_MANIFEST: manifestJson,
      };
      const client = new PiRpcProcessClient({
        modulePath: this.#options.cliPath,
        args,
        cwd,
        env,
        startupTimeoutMs: this.#options.startupTimeoutMs,
        commandTimeoutMs: this.#options.commandTimeoutMs,
        settleTimeoutMs: this.#options.settleTimeoutMs,
        shutdownTimeoutMs: this.#options.shutdownTimeoutMs,
      });
      active.client = client;

      unsubscribe = client.subscribe((event) => {
        switch (event.type) {
          case "agent_start":
            modelAttempt += 1;
            emit("model.requested", "harness", { attempt: modelAttempt });
            break;
          case "message_update": {
            const update = event.assistantMessageEvent as Record<string, unknown> | undefined;
            if (update?.type === "text_delta" && typeof update.delta === "string") {
              emit("model.delta", "harness", { delta: update.delta });
            }
            break;
          }
          case "message_end": {
            const output = extractAssistantText(event);
            if (output !== undefined) lastAssistantText = output;
            break;
          }
          case "tool_execution_start":
            emit("tool.proposed", "harness", {
              toolCallId: event.toolCallId ?? event.id,
              toolName: event.toolName,
            });
            break;
          case "tool_execution_end": {
            const toolCallId = typeof event.toolCallId === "string"
              ? event.toolCallId
              : typeof event.id === "string" ? event.id : undefined;
            if (toolCallId && outcomesByCallId.has(toolCallId)) {
              outcomesByCallId.delete(toolCallId);
            } else if (event.isError === true) {
              emit("tool.failed", "harness", {
                toolCallId,
                toolName: event.toolName,
                status: "failed",
                reason: "pi_tool_failed_before_platform_outcome",
              });
            }
            break;
          }
          case "agent_settled":
            settledAborted = event.aborted === true;
            break;
          case "extension_error":
            active.fatalError = new Error("pi_rpc_extension_error");
            rejectBridgeReady(active.fatalError);
            void client.abort().catch(() => undefined);
            break;
          case "process_closed":
            if (!active.fatalError && !active.cancelReason) {
              active.fatalError = new Error("pi_rpc_process_closed");
              rejectBridgeReady(active.fatalError);
            }
            break;
        }
      });

      let resolveBridgeReady!: () => void;
      const bridgeReady = new Promise<void>((resolve, reject) => {
        resolveBridgeReady = resolve;
        rejectBridgeReady = reject;
      });
      // The extension can report readiness before client.start() resolves.
      // Attach a rejection observer now to avoid a transient unhandled rejection.
      void bridgeReady.catch(() => undefined);
      if (manifest.length > 0) {
        const expectedToolNames = manifest.map((entry) => entry.sdkName).sort();
        unsubscribeReady = client.subscribeIpc((message) => {
          if (!message || typeof message !== "object") return;
          const record = message as { type?: unknown; protocolVersion?: unknown; toolNames?: unknown };
          if (record.type !== "platform_tools_ready") return;
          if (
            record.protocolVersion !== 1 ||
            !Array.isArray(record.toolNames) ||
            record.toolNames.some((name) => typeof name !== "string") ||
            [...record.toolNames].sort().some((name, index) => name !== expectedToolNames[index]) ||
            record.toolNames.length !== expectedToolNames.length
          ) {
            rejectBridgeReady(new Error("pi_rpc_platform_tool_allowlist_mismatch"));
            return;
          }
          resolveBridgeReady();
        });

        const bridge = new PiRpcToolBridge({
          client,
          request,
          onToolCall(toolCallId, toolName) {
            emit("tool.started", "harness", { toolCallId, toolName });
          },
          onOutcome(toolCallId, toolName, outcome) {
            outcomesByCallId.add(toolCallId);
            emit(
              outcome.status === "succeeded" ? "tool.completed" : "tool.failed",
              "tool-runtime",
              {
                toolCallId,
                toolName,
                operationId: outcome.operationId,
                status: outcome.status,
                reason: outcome.status === "succeeded" ? undefined : outcome.reason,
              },
            );
          },
          onDispatchUnknown(toolCallId, toolName) {
            outcomesByCallId.add(toolCallId);
            emit("tool.failed", "harness", {
              toolCallId,
              toolName,
              status: "unknown",
              reason: "tool_invoker_threw",
            });
          },
          onFatal(error) {
            active.fatalError = error;
            void client.abort().catch(() => undefined);
          },
        });
        bridge.start();
        active.bridge = bridge;
      }

      await client.start();
      if (manifest.length > 0) await waitForBridgeReady(bridgeReady, 10_000);
      if (active.fatalError) throw active.fatalError;
      if (active.cancelReason || this.#disposed) {
        return {
          status: "interrupted",
          error: active.cancelReason ?? "harness_disposed",
        };
      }

      emit("run.started", "harness", {
        sdk: "@earendil-works/pi-coding-agent",
        sdkVersion: this.harnessVersion,
        toolCount: manifest.length,
        processIsolation: "child-process",
      });

      await client.promptAndWait(request.prompt);

      const fatalError = getFatalError(active);
      if (fatalError) {
        emit("run.interrupted", "harness", { reason: fatalError.message });
        return { status: "interrupted", error: fatalError.message };
      }
      if (active.cancelReason || settledAborted || this.#disposed) {
        const reason = active.cancelReason ?? "pi_rpc_agent_run_aborted";
        emit("run.interrupted", "harness", { reason });
        return { status: "interrupted", error: reason };
      }

      emit("run.completed", "harness", {
        outputAvailable: lastAssistantText !== undefined,
      });
      return { status: "completed", output: lastAssistantText };
    } catch (error) {
      const fatalError = getFatalError(active);
      if (active.cancelReason || this.#disposed || fatalError) {
        const reason = active.cancelReason ?? fatalError?.message ?? "harness_disposed";
        emit("run.interrupted", "harness", { reason });
        return { status: "interrupted", error: reason };
      }
      const message = error instanceof Error ? error.message : String(error);
      emit("run.failed", "harness", { error: message });
      return { status: "failed", error: message };
    } finally {
      unsubscribe?.();
      unsubscribeReady?.();
      if (!bridgeDisposed) {
        await active.bridge?.dispose().catch(() => undefined);
        bridgeDisposed = true;
      }
      await active.client?.dispose().catch(() => undefined);
      this.#activeRuns.delete(agentRunId);
    }
  }

  async cancel(agentRunId: string, reason: string): Promise<void> {
    const active = this.#activeRuns.get(agentRunId);
    if (!active) return;
    active.cancelReason = reason;
    if (active.client) await active.client.abort();
  }

  async dispose(): Promise<void> {
    if (this.#disposed) return;
    this.#disposed = true;
    await Promise.allSettled(
      [...this.#activeRuns.values()].map(async (active) => {
        if (active.client) {
          await active.client.abort().catch(() => undefined);
          await active.client.dispose();
        }
      }),
    );
  }
}
