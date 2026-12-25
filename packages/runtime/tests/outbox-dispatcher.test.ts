import test from "node:test";
import assert from "node:assert/strict";
import { OutboxDispatcher, type OutboxMessage, type OutboxStore } from "../src/outbox-dispatcher.ts";

function message(overrides: Partial<OutboxMessage> = {}): OutboxMessage {
  return {
    id: "message-1", projectId: "project-1", aggregateType: "task", aggregateId: "task-1",
    aggregateVersion: 1, messageType: "task.created", schemaVersion: 1, payload: {},
    attemptCount: 1, leaseOwner: "worker-1", leaseUntil: "2026-12-25T00:01:00.000Z",
    fencingToken: 7, ...overrides,
  };
}

class FakeStore implements OutboxStore {
  claimed: OutboxMessage[] = [];
  renewed: unknown[] = [];
  acknowledged: unknown[] = [];
  retried: unknown[] = [];
  ackResult = true;
  retryResult = true;
  async claim() { return this.claimed; }
  renewResult = true;
  async renew(input: { messageId: string; ownerId: string; fencingToken: number; leaseSeconds: number }) {
    this.renewed.push(input); return this.renewResult;
  }
  async acknowledge(input: { messageId: string; ownerId: string; fencingToken: number }) {
    this.acknowledged.push(input); return this.ackResult;
  }
  async retry(input: { messageId: string; ownerId: string; fencingToken: number; availableAt: string; error: { name: string; message: string; code?: string }; deadLetter: boolean }) {
    this.retried.push(input); return this.retryResult;
  }
}

const options = {
  ownerId: "worker-1", consumerName: "task-projector", batchSize: 10,
  concurrency: 2, leaseSeconds: 30, maxAttempts: 3,
  baseDelayMs: 1000, maxDelayMs: 10000,
};

test("dispatch acknowledges a successfully handled message", async () => {
  const store = new FakeStore(); store.claimed = [message()];
  let handled = 0;
  const dispatcher = new OutboxDispatcher({
    store, handlers: new Map([["task.created", async () => { handled++; }]]),
  });
  const result = await dispatcher.dispatchOnce(options);
  assert.equal(handled, 1);
  assert.equal(result.delivered, 1);
  assert.equal(store.acknowledged.length, 1);
});

test("retryable failures use bounded exponential full jitter", async () => {
  const store = new FakeStore(); store.claimed = [message({ attemptCount: 2 })];
  const dispatcher = new OutboxDispatcher({
    store, handlers: new Map([["task.created", async () => { throw new Error("temporary"); }]]),
    classifyFailure: () => ({ retryable: true, code: "temporary" }),
    now: () => 1000, random: () => 0.5,
  });
  const result = await dispatcher.dispatchOnce(options);
  assert.equal(result.retried, 1);
  assert.equal(store.retried.length, 1);
  const retry = store.retried[0] as { availableAt: string; deadLetter: boolean; error: { code?: string } };
  assert.equal(retry.availableAt, new Date(2000).toISOString());
  assert.equal(retry.deadLetter, false);
  assert.equal(retry.error.code, "temporary");
});

test("permanent failures and exhausted attempts enter dead letter", async () => {
  const store = new FakeStore();
  store.claimed = [message(), message({ id: "message-2", attemptCount: 3 })];
  const dispatcher = new OutboxDispatcher({
    store, handlers: new Map([["task.created", async () => { throw new Error("invalid payload"); }]]),
    classifyFailure: () => ({ retryable: false }),
    now: () => 1000,
  });
  const result = await dispatcher.dispatchOnce(options);
  assert.equal(result.deadLettered, 2);
  assert.equal(store.retried.length, 2);
  assert.ok((store.retried[0] as { deadLetter: boolean }).deadLetter);
});

test("missing handlers are dead-lettered without invoking a handler", async () => {
  const store = new FakeStore(); store.claimed = [message()];
  const dispatcher = new OutboxDispatcher({ store, handlers: new Map(), now: () => 1000 });
  const result = await dispatcher.dispatchOnce(options);
  assert.equal(result.unhandled, 1);
  assert.equal((store.retried[0] as { deadLetter: boolean }).deadLetter, true);
});

test("lost lease after handler completion is not reported as delivered", async () => {
  const store = new FakeStore(); store.claimed = [message()]; store.ackResult = false;
  const dispatcher = new OutboxDispatcher({
    store, handlers: new Map([["task.created", async () => {}]]),
  });
  const result = await dispatcher.dispatchOnce(options);
  assert.equal(result.leaseLost, 1);
  assert.equal(result.delivered, 0);
});

test("invalid dispatcher options are rejected", async () => {
  const dispatcher = new OutboxDispatcher({ store: new FakeStore(), handlers: new Map() });
  await assert.rejects(() => dispatcher.dispatchOnce({ ...options, batchSize: 0 }), /batchSize/);
});


test("handler lease is renewed and lease loss prevents acknowledgement", async () => {
  const store = new FakeStore(); store.claimed = [message()]; store.renewResult = false;
  let aborted = false;
  const dispatcher = new OutboxDispatcher({
    store,
    handlers: new Map([["task.created", async (_message, context) => {
      await new Promise(resolve => setTimeout(resolve, 350));
      aborted = context.signal.aborted;
    }]]),
  });
  const result = await dispatcher.dispatchOnce({ ...options, leaseSeconds: 0.3 });
  assert.equal(store.renewed.length, 1);
  assert.equal(aborted, true);
  assert.equal(result.leaseLost, 1);
  assert.equal(store.acknowledged.length, 0);
});


test("dispatch waits for the rest of the batch when a store operation fails", async () => {
  const store = new FakeStore();
  store.claimed = [message(), message({ id: "message-2" })];
  store.acknowledge = async function(input) {
    this.acknowledged.push(input);
    if (input.messageId === "message-1") throw new Error("database unavailable");
    return true;
  };
  let handled = 0;
  const dispatcher = new OutboxDispatcher({
    store,
    handlers: new Map([["task.created", async () => { handled++; }]]),
  });
  await assert.rejects(() => dispatcher.dispatchOnce(options), AggregateError);
  assert.equal(handled, 2);
  assert.equal(store.acknowledged.length, 2);
});
