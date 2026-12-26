import type {
  HarnessRunRequest,
  ToolOutcome,
} from "./contracts.ts";
import type { PiRpcProcessClient } from "./pi-rpc-process-client.ts";

export interface PiRpcToolBridgeOptions {
  client: PiRpcProcessClient;
  request: HarnessRunRequest;
  onToolCall?: (toolCallId: string, toolName: string) => void;
  onOutcome?: (toolCallId: string, toolName: string, outcome: ToolOutcome) => void;
  onDispatchUnknown?: (toolCallId: string, toolName: string, error: Error) => void;
  onToolCancel?: (toolCallId: string, toolName: string) => void;
  onFatal?: (error: Error) => void;
  maxMessageBytes?: number;
  maxConcurrentCalls?: number;
}

interface PlatformToolCallMessage {
  type: "platform_tool_call";
  id: string;
  toolCallId: string;
  toolName: string;
  input: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toIpcJson(value: unknown): Record<string, unknown> {
  const serialized = JSON.stringify(value);
  if (serialized === undefined) throw new Error("platform_tool_outcome_not_json_serializable");
  const parsed: unknown = JSON.parse(serialized);
  if (!isRecord(parsed)) throw new Error("platform_tool_outcome_must_be_json_object");
  return parsed;
}

export class PiRpcToolBridge {
  readonly #options: PiRpcToolBridgeOptions;
  readonly #tools = new Map<string, HarnessRunRequest["tools"][number]>();
  readonly #activeIds = new Set<string>();
  readonly #controllers = new Map<string, AbortController>();
  readonly #inFlight = new Set<Promise<void>>();
  #unsubscribe: (() => void) | undefined;
  #disposed = false;
  #failed = false;

  constructor(options: PiRpcToolBridgeOptions) {
    this.#options = options;
    for (const tool of options.request.tools) {
      if (this.#tools.has(tool.name)) throw new Error(`duplicate_platform_tool:${tool.name}`);
      this.#tools.set(tool.name, tool);
    }
  }

  start(): void {
    if (this.#disposed) throw new Error("pi_rpc_tool_bridge_disposed");
    if (this.#unsubscribe) throw new Error("pi_rpc_tool_bridge_already_started");
    this.#unsubscribe = this.#options.client.subscribeIpc((message) => {
      let task!: Promise<void>;
      task = this.#handleMessage(message).finally(() => this.#inFlight.delete(task));
      this.#inFlight.add(task);
    });
  }

  async waitForIdle(timeoutMs = 30_000): Promise<void> {
    if (this.#inFlight.size === 0) return;
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        Promise.allSettled([...this.#inFlight]).then(() => undefined),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("pi_rpc_tool_bridge_idle_timeout")), timeoutMs);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async dispose(waitTimeoutMs = 5_000): Promise<void> {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#unsubscribe?.();
    this.#unsubscribe = undefined;
    for (const controller of this.#controllers.values()) {
      controller.abort("pi_rpc_tool_bridge_disposed");
    }
    await this.waitForIdle(waitTimeoutMs);
  }

  async #handleMessage(message: unknown): Promise<void> {
    if (this.#disposed || this.#failed || !isRecord(message)) return;

    if (message.type === "platform_tool_cancel") {
      if (
        typeof message.id === "string" &&
        typeof message.toolCallId === "string" &&
        typeof message.toolName === "string"
      ) {
        this.#controllers.get(message.id)?.abort("pi_rpc_tool_call_cancelled");
        this.#options.onToolCancel?.(message.toolCallId, message.toolName);
      }
      return;
    }
    if (message.type !== "platform_tool_call") return;

    if (
      typeof message.id !== "string" ||
      typeof message.toolCallId !== "string" ||
      typeof message.toolName !== "string"
    ) {
      this.#fail(new Error("pi_rpc_tool_call_message_invalid"));
      return;
    }

    const call = message as unknown as PlatformToolCallMessage;
    const maxBytes = this.#options.maxMessageBytes ?? 1_048_576;
    let messageBytes: number;
    try {
      const serialized = JSON.stringify(message);
      if (serialized === undefined) throw new Error("message_not_json_serializable");
      messageBytes = Buffer.byteLength(serialized, "utf8");
    } catch {
      this.#fail(new Error("pi_rpc_tool_call_message_not_json_serializable"));
      return;
    }
    if (messageBytes > maxBytes) {
      await this.#sendError(call.id, "platform_tool_call_message_too_large");
      this.#fail(new Error("pi_rpc_tool_call_message_too_large"));
      return;
    }
    if (this.#activeIds.has(call.id)) {
      await this.#sendError(call.id, "platform_tool_call_id_reused");
      this.#fail(new Error("pi_rpc_tool_call_id_reused"));
      return;
    }

    const definition = this.#tools.get(call.toolName);
    if (!definition) {
      await this.#sendError(call.id, "platform_tool_not_allowlisted");
      this.#fail(new Error(`pi_rpc_tool_not_allowlisted:${call.toolName}`));
      return;
    }
    if (this.#activeIds.size >= (this.#options.maxConcurrentCalls ?? 8)) {
      await this.#sendError(call.id, "platform_tool_concurrency_limit");
      this.#fail(new Error("pi_rpc_tool_concurrency_limit"));
      return;
    }

    this.#activeIds.add(call.id);
    const controller = new AbortController();
    this.#controllers.set(call.id, controller);
    try {
      try {
        this.#options.onToolCall?.(call.toolCallId, definition.name);
      } catch {
        // Event consumers cannot block an authorized platform operation.
      }
      let outcome: ToolOutcome;
      try {
        outcome = await this.#options.request.toolInvoker.invoke(
          this.#options.request.context,
          definition.name,
          call.input,
          controller.signal,
        );
      } catch (error) {
        const normalizedError = error instanceof Error ? error : new Error(String(error));
        try {
          this.#options.onDispatchUnknown?.(call.toolCallId, definition.name, normalizedError);
        } catch {
          // Event consumers cannot change the authoritative unknown outcome.
        }
        await this.#sendError(call.id, "tool_runtime_invocation_outcome_unknown");
        this.#fail(normalizedError);
        return;
      }

      try {
        this.#options.onOutcome?.(call.toolCallId, definition.name, outcome);
      } catch {
        // Observability callbacks must not change the authoritative tool outcome.
      }

      await this.#options.client.sendIpc({
        type: "platform_tool_result",
        id: call.id,
        outcome: toIpcJson(outcome),
      });
    } catch (error) {
      // The ToolInvoker outcome is known, but the child could not receive it.
      // Stop the AgentRun so it cannot retry based on a missing result.
      this.#fail(error instanceof Error ? error : new Error(String(error)));
    } finally {
      this.#controllers.delete(call.id);
      this.#activeIds.delete(call.id);
    }
  }

  async #sendError(id: string, reason: string): Promise<void> {
    await this.#options.client.sendIpc({
      type: "platform_tool_error",
      id,
      reason,
    }).catch((error) => {
      this.#fail(error instanceof Error ? error : new Error(String(error)));
    });
  }

  #fail(error: Error): void {
    if (this.#failed) return;
    this.#failed = true;
    this.#options.onFatal?.(error);
  }
}
