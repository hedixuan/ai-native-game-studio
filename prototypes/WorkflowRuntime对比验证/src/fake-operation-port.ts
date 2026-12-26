import type {
  OperationIdentity,
  OperationPort,
  OperationResult,
} from "./contracts.ts";

export interface FakeOperationPortOptions {
  failAfterCommitOnceFor?: ReadonlySet<string>;
  executionDelayMs?: number;
}

export class FakeOperationPort implements OperationPort {
  readonly #options: FakeOperationPortOptions;
  readonly #results = new Map<string, OperationResult>();
  readonly #failedAfterCommit = new Set<string>();
  readonly #attempts = new Map<string, number>();
  readonly cancelledOperationKeys = new Set<string>();
  sideEffectCount = 0;

  constructor(options: FakeOperationPortOptions = {}) {
    this.#options = options;
  }

  get attempts(): ReadonlyMap<string, number> {
    return this.#attempts;
  }

  async execute(input: {
    identity: OperationIdentity;
    payload: Record<string, unknown>;
    signal: AbortSignal;
    heartbeat(details?: unknown): void;
  }): Promise<OperationResult> {
    const key = input.identity.operationKey;
    this.#attempts.set(key, (this.#attempts.get(key) ?? 0) + 1);
    input.heartbeat({ phase: "attempt-started", attempt: this.#attempts.get(key) });

    const previous = this.#results.get(key);
    if (previous) return previous;

    if (input.signal.aborted) {
      return {
        status: "unknown",
        reason: "cancelled_before_outcome_confirmation",
        operationId: `operation:${key}`,
      };
    }

    const delayMs = this.#options.executionDelayMs ?? 0;
    if (delayMs > 0) {
      const startedAt = Date.now();
      while (Date.now() - startedAt < delayMs) {
        if (input.signal.aborted) {
          this.cancelledOperationKeys.add(key);
          return {
            status: "unknown",
            reason: "cancelled_after_dispatch_outcome_unknown",
            operationId: `operation:${key}`,
          };
        }
        input.heartbeat({ phase: "operation-running", elapsedMs: Date.now() - startedAt });
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    }

    const result: OperationResult = {
      status: "succeeded",
      value: { accepted: true, payload: input.payload },
      operationId: `operation:${key}`,
    };
    this.#results.set(key, result);
    this.sideEffectCount += 1;

    if (
      this.#options.failAfterCommitOnceFor?.has(key) &&
      !this.#failedAfterCommit.has(key)
    ) {
      this.#failedAfterCommit.add(key);
      throw new Error("simulated_worker_lost_after_operation_commit");
    }

    return result;
  }

  async reconcile(identity: OperationIdentity): Promise<OperationResult> {
    return this.#results.get(identity.operationKey) ?? {
      status: "unknown",
      reason: "operation_not_found",
      operationId: `operation:${identity.operationKey}`,
    };
  }
}
