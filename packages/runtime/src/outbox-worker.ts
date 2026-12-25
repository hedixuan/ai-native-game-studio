import type { DispatchSummary, OutboxDispatchOptions } from "./outbox-dispatcher.ts";

export interface DispatchCycle {
  dispatchOnce(options: OutboxDispatchOptions): Promise<DispatchSummary>;
}

export type OutboxWorkerOptions = {
  idleDelayMs: number;
  errorDelayMs: number;
  onError?: (error: unknown) => void | Promise<void>;
};

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise(resolve => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}

/**
 * Polling worker loop. Aborting stops new claims and waits for the current
 * dispatch batch to settle; per-message lease renewal remains the dispatcher's
 * responsibility.
 */
export class OutboxWorker {
  private readonly dispatcher: DispatchCycle;
  private readonly dispatchOptions: OutboxDispatchOptions;
  private readonly workerOptions: OutboxWorkerOptions;

  constructor(input: {
    dispatcher: DispatchCycle;
    dispatchOptions: OutboxDispatchOptions;
    workerOptions: OutboxWorkerOptions;
  }) {
    this.dispatcher = input.dispatcher;
    this.dispatchOptions = input.dispatchOptions;
    this.workerOptions = input.workerOptions;
    if (!Number.isFinite(this.workerOptions.idleDelayMs) || this.workerOptions.idleDelayMs <= 0) {
      throw new TypeError("idleDelayMs must be a positive finite number.");
    }
    if (!Number.isFinite(this.workerOptions.errorDelayMs) || this.workerOptions.errorDelayMs <= 0) {
      throw new TypeError("errorDelayMs must be a positive finite number.");
    }
  }

  async run(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      try {
        const result = await this.dispatcher.dispatchOnce(this.dispatchOptions);
        if (signal.aborted) return;
        if (result.claimed === 0) await sleep(this.workerOptions.idleDelayMs, signal);
      } catch (error) {
        if (signal.aborted) return;
        await this.workerOptions.onError?.(error);
        await sleep(this.workerOptions.errorDelayMs, signal);
      }
    }
  }
}
