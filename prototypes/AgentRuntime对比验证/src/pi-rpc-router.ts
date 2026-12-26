import { randomUUID } from "node:crypto";

export interface PiRpcResponse {
  id: string;
  type: "response";
  command: string;
  success: boolean;
  data?: unknown;
  error?: string;
}

export class PiRpcCommandError extends Error {
  readonly command: string;
  readonly requestId: string;

  constructor(
    command: string,
    requestId: string,
    message: string,
  ) {
    super(message);
    this.name = "PiRpcCommandError";
    this.command = command;
    this.requestId = requestId;
  }
}

interface PendingRequest {
  command: string;
  resolve(response: PiRpcResponse): void;
  reject(error: Error): void;
  timeout: NodeJS.Timeout;
}

/**
 * Correlates asynchronous Pi RPC command responses with their request IDs.
 * Non-response records are forwarded as session events.
 */
export class PiRpcResponseRouter {
  readonly #pending = new Map<string, PendingRequest>();
  readonly #onEvent: (event: Record<string, unknown>) => void;
  readonly #onUnmatchedResponse: (response: Record<string, unknown>) => void;
  #closed = false;

  constructor(options: {
    onEvent?: (event: Record<string, unknown>) => void;
    onUnmatchedResponse?: (response: Record<string, unknown>) => void;
  } = {}) {
    this.#onEvent = options.onEvent ?? (() => undefined);
    this.#onUnmatchedResponse = options.onUnmatchedResponse ?? (() => undefined);
  }

  get pendingCount(): number {
    return this.#pending.size;
  }

  async request(
    command: string,
    params: Record<string, unknown>,
    send: (line: string) => void | Promise<void>,
    timeoutMs = 30_000,
  ): Promise<PiRpcResponse> {
    if (this.#closed) throw new Error("rpc_router_closed");
    if (!command.trim()) throw new TypeError("command_required");
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) {
      throw new RangeError("timeoutMs_must_be_a_positive_safe_integer");
    }
    if (Object.hasOwn(params, "id") || Object.hasOwn(params, "type")) {
      throw new TypeError("request_params_must_not_override_id_or_type");
    }

    const id = randomUUID();
    const message = JSON.stringify({ ...params, id, type: command });
    const response = new Promise<PiRpcResponse>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error(`rpc_request_timeout:${command}:${id}`));
      }, timeoutMs);
      this.#pending.set(id, { command, resolve, reject, timeout });
    });

    const failSend = (error: unknown) => {
      const pending = this.#pending.get(id);
      if (!pending) return;
      clearTimeout(pending.timeout);
      this.#pending.delete(id);
      pending.reject(error instanceof Error ? error : new Error(String(error)));
    };

    try {
      const sent = send(message + "\n");
      if (sent && typeof (sent as Promise<void>).then === "function") {
        void sent.catch(failSend);
      }
    } catch (error) {
      failSend(error);
    }

    return response;
  }

  handle(record: Record<string, unknown>): void {
    if (this.#closed) return;

    if (record.type !== "response") {
      this.#onEvent(record);
      return;
    }

    const id = record.id;
    if (typeof id !== "string") {
      this.#onUnmatchedResponse(record);
      return;
    }

    const pending = this.#pending.get(id);
    if (!pending) {
      this.#onUnmatchedResponse(record);
      return;
    }

    clearTimeout(pending.timeout);
    this.#pending.delete(id);

    if (record.command !== pending.command) {
      pending.reject(new PiRpcCommandError(
        pending.command,
        id,
        `rpc_response_command_mismatch:expected=${pending.command}:actual=${String(record.command)}`,
      ));
      return;
    }
    if (typeof record.success !== "boolean") {
      pending.reject(new PiRpcCommandError(
        pending.command,
        id,
        "rpc_response_missing_success_boolean",
      ));
      return;
    }
    if (!record.success) {
      pending.reject(new PiRpcCommandError(
        pending.command,
        id,
        typeof record.error === "string" ? record.error : "rpc_command_failed",
      ));
      return;
    }

    pending.resolve(record as unknown as PiRpcResponse);
  }

  close(reason = "rpc_router_closed"): void {
    if (this.#closed) return;
    this.#closed = true;
    const error = new Error(reason);
    for (const [id, pending] of this.#pending) {
      clearTimeout(pending.timeout);
      pending.reject(error);
      this.#pending.delete(id);
    }
  }
}
