import { fork, spawn, type ChildProcess } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import { PiRpcJsonlDecoder } from "./pi-rpc-framing.ts";
import { PiRpcResponseRouter, type PiRpcResponse } from "./pi-rpc-router.ts";

export interface PiRpcProcessClientOptions {
  /** Absolute executable path; use process.execPath for a pinned Node runtime. */
  /** Absolute executable path for a plain child process. */
  command?: string;
  /** JavaScript entrypoint for a Node child with a dedicated process IPC channel. */
  modulePath?: string;
  /** Argument vector. No shell is ever used. */
  args: string[];
  cwd: string;
  /** Explicit allowlisted environment. Never inherit process.env implicitly. */
  env: NodeJS.ProcessEnv;
  startupTimeoutMs?: number;
  commandTimeoutMs?: number;
  settleTimeoutMs?: number;
  shutdownTimeoutMs?: number;
  maxRecordBytes?: number;
}

export interface PiRpcCloseInfo {
  code: number | null;
  signal: NodeJS.Signals | null;
}

export interface PiRpcPromptResult {
  response: PiRpcResponse;
  events: Record<string, unknown>[];
}

export class PiRpcProcessClient {
  readonly #options: PiRpcProcessClientOptions;
  readonly #decoder: PiRpcJsonlDecoder;
  readonly #router: PiRpcResponseRouter;
  readonly #listeners = new Set<(event: Record<string, unknown>) => void>();
  readonly #ipcListeners = new Set<(message: unknown) => void>();
  #child: ChildProcess | undefined;
  #closePromise: Promise<PiRpcCloseInfo> | undefined;
  #resolveClose: ((info: PiRpcCloseInfo) => void) | undefined;
  #stderrTail = "";
  #started = false;
  #stopping = false;
  #disposed = false;
  #promptActive = false;
  #fatalError: Error | undefined;

  constructor(options: PiRpcProcessClientOptions) {
    if (Boolean(options.command) === Boolean(options.modulePath)) {
      throw new Error("pi_rpc_exactly_one_of_command_or_module_path_required");
    }
    if (options.command !== undefined && !options.command.trim()) {
      throw new Error("pi_rpc_command_required");
    }
    if (options.modulePath !== undefined && !options.modulePath.trim()) {
      throw new Error("pi_rpc_module_path_required");
    }
    if (!options.cwd.trim()) throw new Error("pi_rpc_cwd_required");
    if (!Array.isArray(options.args)) throw new TypeError("pi_rpc_args_must_be_array");
    if (!options.env || typeof options.env !== "object") {
      throw new TypeError("pi_rpc_allowlisted_env_required");
    }
    this.#options = options;
    this.#decoder = new PiRpcJsonlDecoder(options.maxRecordBytes);
    this.#router = new PiRpcResponseRouter({
      onEvent: (event) => this.#publishEvent(event),
      onUnmatchedResponse: (response) => this.#publishEvent({
        type: "unmatched_response",
        response,
      }),
    });
  }

  get stderrTail(): string {
    return this.#stderrTail;
  }

  get isRunning(): boolean {
    return this.#started && this.#child !== undefined && this.#child.exitCode === null && this.#child.signalCode === null;
  }

  subscribe(listener: (event: Record<string, unknown>) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  subscribeIpc(listener: (message: unknown) => void): () => void {
    this.#ipcListeners.add(listener);
    return () => this.#ipcListeners.delete(listener);
  }

  sendIpc(message: Record<string, unknown>): Promise<void> {
    const child = this.#child;
    if (!this.#options.modulePath || !child?.connected || typeof child.send !== "function") {
      return Promise.reject(new Error("pi_rpc_ipc_channel_unavailable"));
    }
    let normalized: Record<string, unknown>;
    try {
      const serialized = JSON.stringify(message);
      if (serialized === undefined) throw new Error("pi_rpc_ipc_message_not_json_serializable");
      normalized = JSON.parse(serialized) as Record<string, unknown>;
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
    return new Promise<void>((resolve, reject) => {
      child.send!(normalized, (error) => error ? reject(error) : resolve());
    });
  }

  async start(): Promise<void> {
    if (this.#disposed) throw new Error("pi_rpc_client_disposed");
    if (this.#started || this.#child) throw new Error("pi_rpc_client_already_started");

    const child = this.#options.modulePath
      ? fork(this.#options.modulePath, this.#options.args, {
          cwd: this.#options.cwd,
          env: this.#options.env,
          stdio: ["pipe", "pipe", "pipe", "ipc"],
          execArgv: [],
          windowsHide: true,
        })
      : spawn(this.#options.command!, this.#options.args, {
          cwd: this.#options.cwd,
          env: this.#options.env,
          stdio: ["pipe", "pipe", "pipe"],
          shell: false,
          windowsHide: true,
        });
    this.#child = child;

    const stdout = child.stdout as Readable | null;
    const stderr = child.stderr as Readable | null;
    const stdin = child.stdin as Writable | null;
    if (!stdout || !stderr || !stdin) {
      this.#fatal(new Error("pi_rpc_child_stdio_unavailable"));
      throw new Error("pi_rpc_child_stdio_unavailable");
    }

    this.#closePromise = new Promise<PiRpcCloseInfo>((resolve) => {
      this.#resolveClose = resolve;
    });

    stdout.on("data", (chunk: Buffer) => this.#handleStdout(chunk));
    stdout.on("error", (error) => this.#fatal(error));
    stdout.on("end", () => {
      try {
        this.#decoder.end();
      } catch (error) {
        this.#fatal(error instanceof Error ? error : new Error(String(error)));
      }
    });
    stderr.on("data", (chunk: Buffer) => {
      this.#stderrTail = (this.#stderrTail + chunk.toString("utf8")).slice(-65_536);
    });
    stderr.on("error", (error) => this.#fatal(error));

    child.once("error", (error) => {
      this.#fatal(error);
    });
    if (this.#options.modulePath) {
      child.on("message", (message) => this.#publishIpc(message));
    }
    child.once("close", (code, signal) => {
      this.#router.close(
        `pi_rpc_process_closed:code=${String(code)}:signal=${String(signal)}`,
      );
      this.#publishEvent({ type: "process_closed", code, signal });
      this.#resolveClose?.({ code, signal });
    });

    await this.#waitForSpawn(child, this.#options.startupTimeoutMs ?? 10_000);
    this.#started = true;

    try {
      await this.request("get_state", {}, this.#options.startupTimeoutMs ?? 10_000);
    } catch (error) {
      await this.stop().catch(() => undefined);
      throw error;
    }
  }

  request(
    command: string,
    params: Record<string, unknown> = {},
    timeoutMs = this.#options.commandTimeoutMs ?? 30_000,
  ): Promise<PiRpcResponse> {
    if (!this.#started || !this.#child) {
      return Promise.reject(new Error("pi_rpc_client_not_started"));
    }
    if (this.#fatalError) return Promise.reject(this.#fatalError);

    return this.#router.request(
      command,
      params,
      (line) => this.#writeLine(line),
      timeoutMs,
    );
  }

  async promptAndWait(
    message: string,
    timeoutMs = this.#options.settleTimeoutMs ?? 120_000,
  ): Promise<PiRpcPromptResult> {
    if (this.#promptActive) throw new Error("pi_rpc_prompt_already_active");
    this.#promptActive = true;

    const events: Record<string, unknown>[] = [];
    let resolveSettled!: () => void;
    let rejectSettled!: (error: Error) => void;
    const settled = new Promise<void>((resolve, reject) => {
      resolveSettled = resolve;
      rejectSettled = reject;
    });
    const unsubscribe = this.subscribe((event) => {
      events.push(event);
      if (event.type === "agent_settled") resolveSettled();
      if (event.type === "process_closed") {
        rejectSettled(new Error("pi_rpc_process_closed_before_agent_settled"));
      }
    });

    try {
      const stateResponse = await this.request("get_state");
      const state = stateResponse.data as { isStreaming?: boolean } | undefined;
      if (state?.isStreaming) throw new Error("pi_rpc_session_already_streaming");

      const response = await this.request("prompt", { message });
      const data = response.data as { disposition?: string } | undefined;
      if (data?.disposition === "handled") return { response, events };
      if (data?.disposition !== "started" && data?.disposition !== "queued") {
        throw new Error(`pi_rpc_unknown_prompt_disposition:${String(data?.disposition)}`);
      }

      if (data.disposition === "queued") {
        // A fresh, non-streaming session should not queue. Abort rather than
        // leave an unobserved prompt running in the child process.
        await this.abort();
        throw new Error("pi_rpc_prompt_unexpectedly_queued");
      }

      await this.#waitForPromise(settled, timeoutMs, "pi_rpc_agent_settle_timeout");
      return { response, events };
    } finally {
      unsubscribe();
      this.#promptActive = false;
    }
  }

  async abort(): Promise<void> {
    if (!this.isRunning) return;
    await this.request("abort", {});
  }

  async stop(): Promise<PiRpcCloseInfo | undefined> {
    const child = this.#child;
    const closePromise = this.#closePromise;
    if (!child || !closePromise) return undefined;
    if (this.#stopping) return this.#waitForClose(closePromise, this.#options.shutdownTimeoutMs ?? 5_000);

    this.#stopping = true;
    if (child.stdin && !child.stdin.destroyed && child.stdin.writable) {
      child.stdin.end();
    }

    let closed = await this.#waitForClose(closePromise, this.#options.shutdownTimeoutMs ?? 5_000);
    if (closed) return closed;

    child.kill("SIGTERM");
    closed = await this.#waitForClose(closePromise, this.#options.shutdownTimeoutMs ?? 5_000);
    if (closed) return closed;

    child.kill("SIGKILL");
    closed = await this.#waitForClose(closePromise, this.#options.shutdownTimeoutMs ?? 5_000);
    if (!closed) throw new Error("pi_rpc_process_did_not_exit_after_sigkill");
    return closed;
  }

  async dispose(): Promise<void> {
    if (this.#disposed) return;
    this.#disposed = true;
    await this.stop();
    this.#listeners.clear();
    this.#ipcListeners.clear();
  }

  async #waitForSpawn(child: ChildProcess, timeoutMs: number): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        clearTimeout(timer);
        child.off("spawn", onSpawn);
        child.off("error", onError);
      };
      const onSpawn = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve();
      };
      const onError = (error: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      };
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error("pi_rpc_process_spawn_timeout"));
      }, timeoutMs);
      child.once("spawn", onSpawn);
      child.once("error", onError);
    });
  }

  async #writeLine(line: string): Promise<void> {
    const stdin = this.#child?.stdin;
    if (!stdin || stdin.destroyed || !stdin.writable) {
      throw new Error("pi_rpc_stdin_not_writable");
    }
    if (stdin.write(line)) return;

    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        stdin.off("drain", onDrain);
        stdin.off("error", onError);
        stdin.off("close", onClose);
      };
      const onDrain = () => {
        cleanup();
        resolve();
      };
      const onError = (error: Error) => {
        cleanup();
        reject(error);
      };
      const onClose = () => {
        cleanup();
        reject(new Error("pi_rpc_stdin_closed_before_drain"));
      };
      stdin.once("drain", onDrain);
      stdin.once("error", onError);
      stdin.once("close", onClose);
    });
  }

  #handleStdout(chunk: Uint8Array): void {
    try {
      for (const record of this.#decoder.push(chunk)) {
        this.#router.handle(record);
      }
    } catch (error) {
      this.#fatal(error instanceof Error ? error : new Error(String(error)));
    }
  }

  #publishIpc(message: unknown): void {
    for (const listener of this.#ipcListeners) {
      try {
        listener(message);
      } catch {
        // Consumer callbacks must not break the process IPC channel.
      }
    }
  }

  #publishEvent(event: Record<string, unknown>): void {
    for (const listener of this.#listeners) {
      try {
        listener(event);
      } catch {
        // Consumer callbacks must not break the protocol reader.
      }
    }
  }

  #fatal(error: Error): void {
    if (this.#fatalError) return;
    this.#fatalError = error;
    this.#router.close(`pi_rpc_protocol_failure:${error.message}`);
    this.#child?.kill("SIGTERM");
  }

  async #waitForPromise<T>(
    promise: Promise<T>,
    timeoutMs: number,
    errorMessage: string,
  ): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(errorMessage)), timeoutMs);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async #waitForClose(
    closePromise: Promise<PiRpcCloseInfo>,
    timeoutMs: number,
  ): Promise<PiRpcCloseInfo | undefined> {
    try {
      return await this.#waitForPromise(
        closePromise,
        timeoutMs,
        "pi_rpc_close_wait_timeout",
      );
    } catch (error) {
      if (error instanceof Error && error.message === "pi_rpc_close_wait_timeout") {
        return undefined;
      }
      throw error;
    }
  }
}
