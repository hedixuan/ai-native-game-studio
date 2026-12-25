export type OutboxMessage = {
  id: string;
  projectId: string | null;
  aggregateType: string;
  aggregateId: string;
  aggregateVersion: number;
  messageType: string;
  schemaVersion: number;
  payload: unknown;
  attemptCount: number;
  leaseOwner: string;
  leaseUntil: string;
  fencingToken: number;
};

export interface OutboxStore {
  claim(input: { ownerId: string; limit: number; leaseSeconds: number; projectId?: string | null }): Promise<OutboxMessage[]>;
  renew(input: { messageId: string; ownerId: string; fencingToken: number; leaseSeconds: number }): Promise<boolean>;
  acknowledge(input: { messageId: string; ownerId: string; fencingToken: number }): Promise<boolean>;
  retry(input: {
    messageId: string;
    ownerId: string;
    fencingToken: number;
    availableAt: string;
    error: { name: string; message: string; code?: string };
    deadLetter: boolean;
  }): Promise<boolean>;
}

export type HandlerContext = {
  messageId: string;
  consumerName: string;
  attempt: number;
  signal: AbortSignal;
};

export type OutboxHandler = (message: OutboxMessage, context: HandlerContext) => Promise<void>;

export type HandlerFailure = {
  retryable: boolean;
  code?: string;
};

export type OutboxDispatchOptions = {
  ownerId: string;
  consumerName: string;
  batchSize: number;
  concurrency?: number;
  leaseSeconds: number;
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
  projectId?: string | null;
};

export type DispatchSummary = {
  claimed: number;
  delivered: number;
  retried: number;
  deadLettered: number;
  leaseLost: number;
  unhandled: number;
};

function errorDetails(error: unknown, code?: string): { name: string; message: string; code?: string } {
  const candidate = error && typeof error === "object"
    ? error as { name?: unknown; message?: unknown; code?: unknown }
    : null;
  const name = typeof candidate?.name === "string" ? candidate.name : "Error";
  const message = typeof candidate?.message === "string" ? candidate.message : String(error);
  const resolvedCode = code ?? (typeof candidate?.code === "string" ? candidate.code : undefined);
  return { name, message: message.slice(0, 2000), ...(resolvedCode ? { code: resolvedCode } : {}) };
}

export class OutboxDispatcher {
  private readonly store: OutboxStore;
  private readonly handlers: ReadonlyMap<string, OutboxHandler>;
  private readonly classifyFailure: (error: unknown) => HandlerFailure;
  private readonly now: () => number;
  private readonly random: () => number;

  constructor(input: {
    store: OutboxStore;
    handlers: ReadonlyMap<string, OutboxHandler>;
    classifyFailure?: (error: unknown) => HandlerFailure;
    now?: () => number;
    random?: () => number;
  }) {
    this.store = input.store;
    this.handlers = input.handlers;
    this.classifyFailure = input.classifyFailure ?? (() => ({ retryable: true }));
    this.now = input.now ?? Date.now;
    this.random = input.random ?? Math.random;
  }

  private retryDelay(attempt: number, options: OutboxDispatchOptions): number {
    const exponent = Math.min(Math.max(attempt - 1, 0), 30);
    const ceiling = Math.min(options.maxDelayMs, options.baseDelayMs * (2 ** exponent));
    const sample = Math.min(Math.max(this.random(), 0), 0.999999999);
    return Math.floor(sample * ceiling);
  }

  private async dispatchMessage(message: OutboxMessage, options: OutboxDispatchOptions): Promise<keyof Omit<DispatchSummary, "claimed">> {
    const handler = this.handlers.get(message.messageType);
    if (!handler) {
      const saved = await this.store.retry({
        messageId: message.id, ownerId: options.ownerId, fencingToken: message.fencingToken,
        availableAt: new Date(this.now()).toISOString(),
        error: { name: "UnhandledMessageType", message: `No handler registered for ${message.messageType}`, code: "unhandled_message_type" },
        deadLetter: true,
      });
      return saved ? "unhandled" : "leaseLost";
    }

    const controller = new AbortController();
    let leaseLost = false;
    let renewal = Promise.resolve();
    const heartbeat = setInterval(() => {
      renewal = renewal.then(async () => {
        if (leaseLost) return;
        try {
          const renewed = await this.store.renew({
            messageId: message.id,
            ownerId: options.ownerId,
            fencingToken: message.fencingToken,
            leaseSeconds: options.leaseSeconds,
          });
          if (!renewed) {
            leaseLost = true;
            controller.abort(new Error("Outbox lease ownership was lost."));
          }
        } catch {
          leaseLost = true;
          controller.abort(new Error("Outbox lease renewal failed."));
        }
      });
    }, Math.max(250, Math.floor(options.leaseSeconds * 1000 / 3)));
    heartbeat.unref?.();

    let handlerError: unknown;
    let handlerFailed = false;
    try {
      await handler(message, {
        messageId: message.id,
        consumerName: options.consumerName,
        attempt: message.attemptCount,
        signal: controller.signal,
      });
    } catch (error) {
      handlerFailed = true;
      handlerError = error;
    } finally {
      clearInterval(heartbeat);
      await renewal;
    }

    if (leaseLost) return "leaseLost";
    if (handlerFailed) {
      const failure = this.classifyFailure(handlerError);
      const deadLetter = !failure.retryable || message.attemptCount >= options.maxAttempts;
      const delay = deadLetter ? 0 : this.retryDelay(message.attemptCount, options);
      const saved = await this.store.retry({
        messageId: message.id,
        ownerId: options.ownerId,
        fencingToken: message.fencingToken,
        availableAt: new Date(this.now() + delay).toISOString(),
        error: errorDetails(handlerError, failure.code),
        deadLetter,
      });
      if (!saved) return "leaseLost";
      return deadLetter ? "deadLettered" : "retried";
    }

    const acknowledged = await this.store.acknowledge({
      messageId: message.id,
      ownerId: options.ownerId,
      fencingToken: message.fencingToken,
    });
    return acknowledged ? "delivered" : "leaseLost";
  }

  async dispatchOnce(options: OutboxDispatchOptions): Promise<DispatchSummary> {
    this.validateOptions(options);
    const messages = await this.store.claim({
      ownerId: options.ownerId,
      limit: options.batchSize,
      leaseSeconds: options.leaseSeconds,
      projectId: options.projectId,
    });
    const summary: DispatchSummary = {
      claimed: messages.length, delivered: 0, retried: 0,
      deadLettered: 0, leaseLost: 0, unhandled: 0,
    };
    let cursor = 0;
    const errors: unknown[] = [];
    const worker = async () => {
      while (true) {
        const index = cursor++;
        if (index >= messages.length) return;
        try {
          const outcome = await this.dispatchMessage(messages[index]!, options);
          summary[outcome]++;
        } catch (error) {
          errors.push(error);
        }
      }
    };
    const concurrency = Math.min(options.concurrency ?? 1, Math.max(messages.length, 1));
    await Promise.all(Array.from({ length: concurrency }, () => worker()));
    if (errors.length > 0) throw new AggregateError(errors, "One or more outbox message operations failed.");
    return summary;
  }

  private validateOptions(options: OutboxDispatchOptions): void {
    for (const [key, value] of Object.entries({
      batchSize: options.batchSize,
      concurrency: options.concurrency ?? 1,
      leaseSeconds: options.leaseSeconds,
      maxAttempts: options.maxAttempts,
      baseDelayMs: options.baseDelayMs,
      maxDelayMs: options.maxDelayMs,
    })) {
      if (!Number.isFinite(value) || value <= 0) throw new TypeError(`${key} must be a positive finite number.`);
    }
    if (options.maxDelayMs < options.baseDelayMs) throw new TypeError("maxDelayMs must be >= baseDelayMs.");
    if (!options.ownerId || !options.consumerName) throw new TypeError("ownerId and consumerName are required.");
  }
}
