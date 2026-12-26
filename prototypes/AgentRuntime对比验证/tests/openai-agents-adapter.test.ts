import test from "node:test";
import assert from "node:assert/strict";
import { ScriptedModel, assistantMessage, functionCall, modelResponder } from "@openai/agents/testing";
import { OpenAIAgentsAdapter } from "../src/openai-agents-adapter.ts";
import type {
  ToolCallContext,
  ToolDefinition,
  ToolInvoker,
  ToolOutcome,
} from "../src/contracts.ts";

const context: ToolCallContext = {
  projectId: "project-a",
  taskRunId: "task-openai-1",
  agentRunId: "agent-openai-1",
  workspaceId: "workspace-a",
};

const readTool: ToolDefinition<{ path: string }> = {
  name: "workspace.read",
  risk: "R0",
  description: "Read a file from the authorized fixture workspace.",
  inputSchema: {
    $schema: "https://json-schema.org/draft/2020-12/schema",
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

function createRequest(
  model: ScriptedModel,
  toolInvoker: ToolInvoker,
  tools: ToolDefinition[] = [readTool],
  emitted: Array<{ kind: string; source: string; payload?: Record<string, unknown> }> = [],
) {
  return {
    context,
    prompt: "Inspect the project manifest.",
    tools,
    toolInvoker,
    emit(event: { kind: string; source: string; payload?: Record<string, unknown> }) {
      emitted.push(event);
    },
  };
}

test("runs a scripted read-only tool call through the platform ToolInvoker", async () => {
  const model = new ScriptedModel([
    [functionCall("workspace_read", { path: "project.json" }, { callId: "call_read_1" })],
    [assistantMessage("The project manifest was inspected.")],
  ]);
  const invocations: Array<{ toolName: string; input: unknown }> = [];
  const toolInvoker: ToolInvoker = {
    async invoke(_context, toolName, input): Promise<ToolOutcome> {
      invocations.push({ toolName, input });
      return {
        status: "succeeded",
        value: { name: "fixture-game" },
        operationId: "operation-1",
      };
    },
  };
  const emitted: Array<{ kind: string; source: string; payload?: Record<string, unknown> }> = [];
  const adapter = new OpenAIAgentsAdapter({ model, modelFingerprint: "scripted-test-model" });
  const result = await adapter.start(createRequest(model, toolInvoker, [readTool], emitted));

  assert.equal(result.status, "completed");
  assert.equal(result.output, "The project manifest was inspected.");
  assert.deepEqual(invocations, [{
    toolName: "workspace.read",
    input: { path: "project.json" },
  }]);
  assert.deepEqual(emitted.map((event) => event.kind), [
    "run.started",
    "model.requested",
    "tool.proposed",
    "tool.started",
    "tool.completed",
    "model.delta",
    "run.completed",
  ]);
  assert.equal(emitted[4]?.source, "tool-runtime");
  assert.equal(model.calls.length, 2);
  model.assertComplete();
  await adapter.dispose();
});

test("returns platform rejection to the model without bypassing authorization", async () => {
  const model = new ScriptedModel([
    [functionCall("workspace_read", { path: "../secret.txt" }, { callId: "call_read_2" })],
    [assistantMessage("The platform rejected the requested path.")],
  ]);
  let calls = 0;
  const toolInvoker: ToolInvoker = {
    async invoke(): Promise<ToolOutcome> {
      calls += 1;
      return {
        status: "rejected",
        reason: "path_outside_workspace",
        operationId: "operation-rejected",
      };
    },
  };
  const emitted: Array<{ kind: string; source: string; payload?: Record<string, unknown> }> = [];
  const adapter = new OpenAIAgentsAdapter({ model, modelFingerprint: "scripted-test-model" });
  const result = await adapter.start(createRequest(model, toolInvoker, [readTool], emitted));

  assert.equal(result.status, "completed");
  assert.equal(calls, 1);
  assert.ok(emitted.some((event) =>
    event.kind === "tool.failed" &&
    event.source === "tool-runtime" &&
    event.payload?.status === "rejected",
  ));
  model.assertComplete();
  await adapter.dispose();
});

test("does not start when platform tool names collide after SDK normalization", async () => {
  const secondTool: ToolDefinition<{ path: string }> = {
    ...readTool,
    name: "workspace/read",
  };
  const model = new ScriptedModel([[assistantMessage("Should not run.")]]); 
  const adapter = new OpenAIAgentsAdapter({ model, modelFingerprint: "scripted-test-model" });
  const events: string[] = [];
  const result = await adapter.start({
    context,
    prompt: "Do not run.",
    tools: [readTool, secondTool],
    toolInvoker: { async invoke() {
      throw new Error("tool_invoker_must_not_be_called");
    } },
    emit(event) { events.push(event.kind); },
  });

  assert.equal(result.status, "failed");
  assert.match(result.error ?? "", /tool_name_collision/);
  assert.deepEqual(events, ["run.failed"]);
  assert.equal(model.calls.length, 0);
  await adapter.dispose();
});

test("rejects non-object schemas before calling the model", async () => {
  const invalidTool: ToolDefinition = {
    ...readTool,
    name: "invalid.scalar",
    inputSchema: { type: "string" },
  };
  const model = new ScriptedModel([[assistantMessage("Should not run.")]]);
  const adapter = new OpenAIAgentsAdapter({ model, modelFingerprint: "scripted-test-model" });
  const result = await adapter.start({
    context,
    prompt: "Do not run.",
    tools: [invalidTool],
    toolInvoker: { async invoke() {
      throw new Error("tool_invoker_must_not_be_called");
    } },
    emit() {},
  });

  assert.equal(result.status, "failed");
  assert.match(result.error ?? "", /tool_schema_root_must_be_object/);
  assert.equal(model.calls.length, 0);
  await adapter.dispose();
});

test("aborts the active model request when the platform cancels the run", async () => {
  let markStarted!: () => void;
  const started = new Promise<void>((resolve) => { markStarted = resolve; });
  const model = new ScriptedModel([
    modelResponder(async (call) => {
      markStarted();
      const signal = call.request.signal;
      if (!signal) throw new Error("scripted_model_request_missing_abort_signal");
      await new Promise<void>((resolve) => {
        if (signal.aborted) {
          resolve();
          return;
        }
        signal.addEventListener("abort", () => resolve(), { once: true });
      });
      return [assistantMessage("The scripted model observed cancellation.")];
    }),
  ]);
  const adapter = new OpenAIAgentsAdapter({ model, modelFingerprint: "scripted-test-model" });
  const running = adapter.start({
    context,
    prompt: "Wait for cancellation.",
    tools: [],
    toolInvoker: { async invoke() {
      throw new Error("no_tools_expected");
    } },
    emit() {},
  });

  await started;
  await adapter.cancel(context.agentRunId, "operator_cancelled");
  let timeout!: NodeJS.Timeout;
  const timeoutGuard = new Promise<never>((_, reject) => {
    timeout = setTimeout(() => reject(new Error("cancellation_test_timeout")), 2_000);
  });
  const result = await Promise.race([running, timeoutGuard]);
  clearTimeout(timeout);

  assert.equal(result.status, "interrupted");
  assert.match(result.error ?? "", /operator_cancelled/);
  assert.equal(adapter.capabilities.cancellation, "best-effort");
  model.assertComplete();
  await adapter.dispose();
});

test("aborts the AgentRun when ToolInvoker throws with an unknown side-effect outcome", async () => {
  const model = new ScriptedModel([
    [functionCall("workspace_read", { path: "project.json" }, { callId: "call_read_unknown" })],
  ]);
  const emitted: Array<{ kind: string; source: string; payload?: Record<string, unknown> }> = [];
  const adapter = new OpenAIAgentsAdapter({ model, modelFingerprint: "scripted-test-model" });
  const result = await adapter.start(createRequest(
    model,
    { async invoke() {
      throw new Error("connection_lost_after_dispatch");
    } },
    [readTool],
    emitted,
  ));

  assert.equal(result.status, "interrupted");
  assert.match(result.error ?? "", /tool_runtime_invocation_outcome_unknown/);
  assert.ok(emitted.some((event) =>
    event.kind === "tool.failed" &&
    event.payload?.status === "unknown" &&
    event.payload?.reason === "tool_invoker_threw",
  ));
  assert.equal(model.calls.length, 1);
  model.assertComplete();
  await adapter.dispose();
});

test("requires an explicit non-empty model fingerprint", () => {
  assert.throws(
    () => new OpenAIAgentsAdapter({
      model: undefined as never,
      modelFingerprint: "   ",
    }),
    /openai_model_fingerprint_required/,
  );
});
