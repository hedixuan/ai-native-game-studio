import test from "node:test";
import assert from "node:assert/strict";
import { OpenAIProvider } from "@openai/agents";
import { OpenAIAgentsAdapter } from "../src/openai-agents-adapter.ts";
import type {
  ToolCallContext,
  ToolDefinition,
  ToolInvoker,
  ToolOutcome,
} from "../src/contracts.ts";
import { createMockOpenAIServer } from "./helpers/mock-openai-server.ts";

const context: ToolCallContext = {
  projectId: "project-ar05-openai",
  taskRunId: "task-ar05-openai-1",
  agentRunId: "agent-ar05-openai-1",
  workspaceId: "workspace-ar05-openai",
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
    ) throw new Error("invalid_input");
    return { path: value.path };
  },
};

test("AR-05: OpenAI AgentRun cancellation reaches an in-flight ToolInvoker", async () => {
  const server = await createMockOpenAIServer();
  const provider = new OpenAIProvider({
    apiKey: "deterministic-test-key",
    baseURL: server.baseUrl,
    useResponses: false,
  });
  const model = await provider.getModel("mock-model");
  const adapter = new OpenAIAgentsAdapter({ model, modelFingerprint: "mock-ar05" });

  let resolveStarted!: (signal: AbortSignal) => void;
  const started = new Promise<AbortSignal>((resolve) => { resolveStarted = resolve; });
  let observedSignal: AbortSignal | undefined;
  const toolInvoker: ToolInvoker = {
    async invoke(_context, _toolName, _input, signal) {
      assert.ok(signal);
      observedSignal = signal;
      resolveStarted(signal);
      return await new Promise<ToolOutcome>((resolve) => {
        const finish = () => resolve({
          status: "unknown",
          reason: "cancelled_after_dispatch_outcome_unconfirmed",
          operationId: "ar05-openai-operation-1",
        });
        if (signal.aborted) finish();
        else signal.addEventListener("abort", finish, { once: true });
      });
    },
  };

  try {
    const run = adapter.start({
      context,
      prompt: "Read project.json.",
      tools: [readTool],
      toolInvoker,
      emit: () => undefined,
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("tool_invoker_start_timeout")), 10_000);
    });
    const signal = await Promise.race([started, timeout]);
    if (timer) clearTimeout(timer);
    await adapter.cancel(context.agentRunId, "user_cancelled");
    const result = await run;

    assert.equal(signal.aborted, true);
    assert.equal(observedSignal?.aborted, true);
    assert.equal(result.status, "interrupted");
    assert.equal(server.requests.length, 1);
  } finally {
    await adapter.dispose();
    await provider.close();
    await server.close();
  }
});
