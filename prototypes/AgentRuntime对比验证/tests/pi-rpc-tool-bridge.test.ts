import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PiRpcProcessClient } from "../src/pi-rpc-process-client.ts";
import { PiRpcToolBridge } from "../src/pi-rpc-tool-bridge.ts";
import type {
  HarnessRunRequest,
  ToolCallContext,
  ToolDefinition,
  ToolInvoker,
  ToolOutcome,
} from "../src/contracts.ts";

const context: ToolCallContext = {
  projectId: "project-rpc",
  taskRunId: "task-rpc-1",
  agentRunId: "agent-rpc-1",
  workspaceId: "workspace-rpc",
};

const readTool: ToolDefinition<{ path: string }> = {
  name: "workspace.read",
  risk: "R0",
  description: "Read a file from the authorized fixture workspace.",
  inputSchema: {
    type: "object",
    properties: { path: { type: "string" } },
    required: ["path"],
    additionalProperties: false,
  },
  parseInput(value) {
    if (
      typeof value !== "object" ||
      value === null ||
      !("path" in value) ||
      typeof value.path !== "string"
    ) {
      throw new Error("invalid_input");
    }
    return { path: value.path };
  },
};

const fakeBridgeCli = `
let buffer = Buffer.alloc(0);
process.on("message", (message) => {
  if (!message || typeof message !== "object") return;
  if (message.type === "platform_tool_result" || message.type === "platform_tool_error") {
    process.send({ type: "bridge_ack", id: message.id, outcome: message.outcome, reason: message.reason });
    process.stdout.write(JSON.stringify({ type: "agent_settled", aborted: false }) + "\\n");
  }
});
process.stdin.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  while (true) {
    const newline = buffer.indexOf(0x0a);
    if (newline < 0) break;
    const line = buffer.subarray(0, newline);
    buffer = buffer.subarray(newline + 1);
    if (!line.length) continue;
    const command = JSON.parse(line.toString("utf8"));
    if (command.type === "get_state") {
      process.stdout.write(JSON.stringify({
        id: command.id, type: "response", command: command.type,
        success: true, data: { isStreaming: false }
      }) + "\\n");
    } else if (command.type === "prompt") {
      process.stdout.write(JSON.stringify({
        id: command.id, type: "response", command: command.type,
        success: true, data: { disposition: "started" }
      }) + "\\n");
      process.send({
        type: "platform_tool_call",
        id: "ipc-call-1",
        toolCallId: "tool-call-1",
        toolName: process.env.TEST_TOOL_NAME,
        input: { path: "project.json" }
      }, () => {
        if (process.env.TEST_CRASH_AFTER_TOOL === "1") {
          setTimeout(() => process.exit(17), 100);
        }
        if (process.env.TEST_CANCEL_TOOL === "1") {
          setTimeout(() => process.send({
            type: "platform_tool_cancel",
            id: "ipc-call-1",
            toolCallId: "tool-call-1",
            toolName: process.env.TEST_TOOL_NAME
          }), 10);
        }
      });
    }
  }
});
process.stdin.on("end", () => process.exit(0));
`;

async function withRpcProcess(
  toolName: string,
  run: (client: PiRpcProcessClient) => Promise<void>,
  extraEnv: Record<string, string> = {},
) {
  const cwd = await mkdtemp(join(tmpdir(), "pi-rpc-bridge-"));
  const modulePath = join(cwd, "fake-pi-cli.js");
  await writeFile(modulePath, fakeBridgeCli);
  const client = new PiRpcProcessClient({
    modulePath,
    args: [],
    cwd,
    env: {
      PATH: process.env.PATH ?? "",
      TEST_TOOL_NAME: toolName,
      ...extraEnv,
    },
    startupTimeoutMs: 5_000,
    commandTimeoutMs: 5_000,
    settleTimeoutMs: 5_000,
    shutdownTimeoutMs: 2_000,
  });
  try {
    await client.start();
    await run(client);
  } finally {
    await client.dispose().catch(() => undefined);
    await rm(cwd, { recursive: true, force: true });
  }
}

function makeRequest(toolInvoker: ToolInvoker, tools: ToolDefinition[] = [readTool]): HarnessRunRequest {
  return {
    context,
    prompt: "Inspect the project.",
    tools,
    toolInvoker,
    emit() {},
  };
}

test("bridges an RPC extension tool call through the platform ToolInvoker", async () => {
  await withRpcProcess("workspace.read", async (client) => {
    const invocations: Array<{ toolName: string; input: unknown }> = [];
    const outcome: ToolOutcome = {
      status: "succeeded",
      value: { name: "fixture-game" },
      operationId: "rpc-operation-1",
    };
    const toolInvoker: ToolInvoker = {
      async invoke(_context, toolName, input) {
        invocations.push({ toolName, input });
        return outcome;
      },
    };
    const observed: Array<{ toolCallId: string; toolName: string; outcome: ToolOutcome }> = [];
    const bridge = new PiRpcToolBridge({
      client,
      request: makeRequest(toolInvoker),
      onOutcome(toolCallId, toolName, result) {
        observed.push({ toolCallId, toolName, outcome: result });
      },
    });
    bridge.start();

    const ackPromise = new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("bridge_ack_timeout")), 2_000);
      const unsubscribe = client.subscribeIpc((message) => {
        const record = message as { type?: string };
        if (record.type === "bridge_ack") {
          clearTimeout(timer);
          unsubscribe();
          resolve(message);
        }
      });
    });
    await client.promptAndWait("Inspect the project.");
    const ack = await ackPromise as { outcome: ToolOutcome };

    assert.deepEqual(invocations, [{
      toolName: "workspace.read",
      input: { path: "project.json" },
    }]);
    assert.deepEqual(observed, [{
      toolCallId: "tool-call-1",
      toolName: "workspace.read",
      outcome,
    }]);
    assert.deepEqual(ack.outcome, outcome);
    await bridge.dispose();
  });
});

test("rejects an IPC tool call outside the platform allowlist", async () => {
  await withRpcProcess("workspace.write", async (client) => {
    let invocations = 0;
    let fatal: Error | undefined;
    const bridge = new PiRpcToolBridge({
      client,
      request: makeRequest({
        async invoke() {
          invocations += 1;
          throw new Error("must_not_dispatch");
        },
      }),
      onFatal(error) { fatal = error; },
    });
    bridge.start();

    const ackPromise = new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("bridge_ack_timeout")), 2_000);
      const unsubscribe = client.subscribeIpc((message) => {
        const record = message as { type?: string };
        if (record.type === "bridge_ack") {
          clearTimeout(timer);
          unsubscribe();
          resolve(message);
        }
      });
    });
    await client.promptAndWait("Try an unregistered tool.");
    const ack = await ackPromise as { reason: string };

    assert.equal(invocations, 0);
    assert.match(fatal?.message ?? "", /pi_rpc_tool_not_allowlisted/);
    assert.equal(ack.reason, "platform_tool_not_allowlisted");
    await bridge.dispose();
  });
});

test("forwards RPC tool cancellation to the platform ToolInvoker signal", async () => {
  await withRpcProcess("workspace.read", async (client) => {
    let signalAborted = false;
    const cancellations: Array<{ toolCallId: string; toolName: string }> = [];
    const observed: ToolOutcome[] = [];
    const bridge = new PiRpcToolBridge({
      client,
      request: makeRequest({
        async invoke(_context, _toolName, _input, signal) {
          assert.ok(signal);
          return new Promise<ToolOutcome>((resolve) => {
            if (signal.aborted) {
              signalAborted = true;
              resolve({
                status: "unknown",
                reason: "cancelled_after_dispatch",
                operationId: "rpc-cancel-operation-1",
              });
              return;
            }
            signal.addEventListener("abort", () => {
              signalAborted = true;
              resolve({
                status: "unknown",
                reason: "cancelled_after_dispatch",
                operationId: "rpc-cancel-operation-1",
              });
            }, { once: true });
          });
        },
      }),
      onToolCancel(toolCallId, toolName) {
        cancellations.push({ toolCallId, toolName });
      },
      onOutcome(_toolCallId, _toolName, outcome) {
        observed.push(outcome);
      },
    });
    bridge.start();

    const ackPromise = new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("bridge_ack_timeout")), 2_000);
      const unsubscribe = client.subscribeIpc((message) => {
        const record = message as { type?: string };
        if (record.type === "bridge_ack") {
          clearTimeout(timer);
          unsubscribe();
          resolve(message);
        }
      });
    });
    await client.promptAndWait("Start a tool call and cancel it.");
    const ack = await ackPromise as { outcome: ToolOutcome };

    assert.equal(signalAborted, true);
    assert.deepEqual(cancellations, [{
      toolCallId: "tool-call-1",
      toolName: "workspace.read",
    }]);
    assert.equal(observed[0]?.status, "unknown");
    assert.equal(ack.outcome.status, "unknown");
    await bridge.dispose();
  }, { TEST_CANCEL_TOOL: "1" });
});

test("AR-06: child process crash after dispatch preserves unknown ToolInvoker outcome without retry", async () => {
  await withRpcProcess("workspace.read", async (client) => {
    let resolveStarted!: (signal: AbortSignal) => void;
    const started = new Promise<AbortSignal>((resolve) => { resolveStarted = resolve; });
    let invocationCount = 0;
    let observedSignal: AbortSignal | undefined;
    const outcomes: ToolOutcome[] = [];
    const toolInvoker: ToolInvoker = {
      async invoke(_context, _toolName, _input, signal) {
        assert.ok(signal);
        invocationCount += 1;
        observedSignal = signal;
        resolveStarted(signal);
        return await new Promise<ToolOutcome>((resolve) => {
          const finishUnknown = () => resolve({
            status: "unknown",
            reason: "child_process_lost_before_tool_result_ack",
            operationId: "ar06-crash-operation-1",
          });
          if (signal.aborted) finishUnknown();
          else signal.addEventListener("abort", finishUnknown, { once: true });
        });
      },
    };
    const bridge = new PiRpcToolBridge({
      client,
      request: makeRequest(toolInvoker),
      onOutcome(_toolCallId, _toolName, outcome) {
        outcomes.push(outcome);
      },
    });
    bridge.start();

    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("tool_dispatch_start_timeout")), 2_000);
    });
    const promptResult = client.promptAndWait("Dispatch a tool and then crash.")
      .then(
        () => ({ status: "resolved" as const }),
        (error: unknown) => ({ status: "rejected" as const, error }),
      );

    try {
      const signal = await Promise.race([started, timeout]);
      if (timer) clearTimeout(timer);
      const processResult = await promptResult;
      assert.equal(processResult.status, "rejected");
      assert.equal(invocationCount, 1);
      assert.equal(observedSignal, signal);
      await bridge.dispose();

      assert.equal(signal.aborted, true);
      assert.equal(outcomes.length, 1);
      assert.equal(outcomes[0].status, "unknown");
      if (outcomes[0].status === "unknown") {
        assert.equal(outcomes[0].operationId, "ar06-crash-operation-1");
      }
      assert.equal(invocationCount, 1);
    } finally {
      if (timer) clearTimeout(timer);
      await bridge.dispose().catch(() => undefined);
    }
  }, { TEST_CRASH_AFTER_TOOL: "1" });
});
