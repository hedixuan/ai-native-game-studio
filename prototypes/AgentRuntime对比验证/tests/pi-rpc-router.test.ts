import test from "node:test";
import assert from "node:assert/strict";
import {
  PiRpcCommandError,
  PiRpcResponseRouter,
} from "../src/pi-rpc-router.ts";

function parseCommand(line: string): Record<string, unknown> {
  assert.ok(line.endsWith("\n"));
  return JSON.parse(line) as Record<string, unknown>;
}

test("correlates concurrent command responses by ID, not arrival order", async () => {
  const router = new PiRpcResponseRouter();
  const sent: string[] = [];
  const first = router.request("get_state", {}, (line) => { sent.push(line); });
  const second = router.request("get_messages", {}, (line) => { sent.push(line); });

  const firstCommand = parseCommand(sent[0]);
  const secondCommand = parseCommand(sent[1]);
  assert.notEqual(firstCommand.id, secondCommand.id);
  assert.equal(router.pendingCount, 2);

  router.handle({
    id: secondCommand.id,
    type: "response",
    command: "get_messages",
    success: true,
    data: { messages: [] },
  });
  router.handle({
    id: firstCommand.id,
    type: "response",
    command: "get_state",
    success: true,
    data: { isStreaming: false },
  });

  assert.deepEqual((await first).data, { isStreaming: false });
  assert.deepEqual((await second).data, { messages: [] });
  assert.equal(router.pendingCount, 0);
  router.close();
});

test("forwards non-response records as session events", () => {
  const events: Record<string, unknown>[] = [];
  const router = new PiRpcResponseRouter({ onEvent: (event) => events.push(event) });
  router.handle({ type: "agent_settled" });
  assert.deepEqual(events, [{ type: "agent_settled" }]);
  router.close();
});

test("rejects a response for the wrong command", async () => {
  const router = new PiRpcResponseRouter();
  let command = "";
  const pending = router.request("get_state", {}, (line) => {
    command = String(parseCommand(line).id);
  });

  router.handle({
    id: command,
    type: "response",
    command: "get_messages",
    success: true,
  });

  await assert.rejects(
    pending,
    (error: unknown) => error instanceof PiRpcCommandError &&
      error.message.includes("rpc_response_command_mismatch"),
  );
  router.close();
});

test("rejects unsuccessful command responses", async () => {
  const router = new PiRpcResponseRouter();
  let id = "";
  const pending = router.request("prompt", { message: "hello" }, (line) => {
    id = String(parseCommand(line).id);
  });

  router.handle({
    id,
    type: "response",
    command: "prompt",
    success: false,
    error: "prompt_rejected",
  });

  await assert.rejects(pending, /prompt_rejected/);
  router.close();
});

test("rejects pending commands when the process connection closes", async () => {
  const router = new PiRpcResponseRouter();
  const pending = router.request("get_state", {}, () => undefined);
  router.close("child_process_exited");

  await assert.rejects(pending, /child_process_exited/);
  assert.equal(router.pendingCount, 0);
});

test("times out commands that never receive a response", async () => {
  const router = new PiRpcResponseRouter();
  const pending = router.request("get_state", {}, () => undefined, 5);
  await assert.rejects(pending, /rpc_request_timeout:get_state/);
  assert.equal(router.pendingCount, 0);
  router.close();
});

test("rejects caller attempts to override protocol fields", async () => {
  const router = new PiRpcResponseRouter();
  await assert.rejects(
    router.request("get_state", { id: "forged" }, () => undefined),
    /must_not_override_id_or_type/,
  );
  router.close();
});

test("reports responses that have no matching pending request", () => {
  const unmatched: Record<string, unknown>[] = [];
  const router = new PiRpcResponseRouter({
    onUnmatchedResponse: (record) => unmatched.push(record),
  });
  router.handle({ id: "unknown", type: "response", command: "get_state", success: true });
  assert.equal(unmatched.length, 1);
  router.close();
});
