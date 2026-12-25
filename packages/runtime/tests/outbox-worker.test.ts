import test from "node:test";
import assert from "node:assert/strict";
import { OutboxWorker } from "../src/outbox-worker.ts";
import type { DispatchSummary, OutboxDispatchOptions } from "../src/outbox-dispatcher.ts";

const options: OutboxDispatchOptions = {
  ownerId: "worker-1", consumerName: "test-consumer", batchSize: 10,
  leaseSeconds: 30, maxAttempts: 3, baseDelayMs: 100, maxDelayMs: 1000,
};
const empty: DispatchSummary = {
  claimed: 0, delivered: 0, retried: 0, deadLettered: 0, leaseLost: 0, unhandled: 0,
};

test("worker stops before claiming when already aborted", async () => {
  const controller = new AbortController();
  controller.abort();
  let calls = 0;
  const worker = new OutboxWorker({
    dispatcher: { dispatchOnce: async () => { calls++; return empty; } },
    dispatchOptions: options,
    workerOptions: { idleDelayMs: 5, errorDelayMs: 5 },
  });
  await worker.run(controller.signal);
  assert.equal(calls, 0);
});

test("worker stops polling after a dispatch cycle observes shutdown", async () => {
  const controller = new AbortController();
  let calls = 0;
  const worker = new OutboxWorker({
    dispatcher: {
      dispatchOnce: async (_options: OutboxDispatchOptions) => {
        calls++;
        controller.abort();
        return { ...empty, claimed: 1, delivered: 1 };
      },
    },
    dispatchOptions: options,
    workerOptions: { idleDelayMs: 5, errorDelayMs: 5 },
  });
  await worker.run(controller.signal);
  assert.equal(calls, 1);
});

test("worker backs off after dispatch errors and reports them", async () => {
  const controller = new AbortController();
  let calls = 0;
  let errors = 0;
  const worker = new OutboxWorker({
    dispatcher: {
      dispatchOnce: async () => {
        calls++;
        if (calls === 1) throw new Error("database unavailable");
        controller.abort();
        return empty;
      },
    },
    dispatchOptions: options,
    workerOptions: {
      idleDelayMs: 5, errorDelayMs: 5,
      onError: () => { errors++; },
    },
  });
  await worker.run(controller.signal);
  assert.equal(calls, 2);
  assert.equal(errors, 1);
});
