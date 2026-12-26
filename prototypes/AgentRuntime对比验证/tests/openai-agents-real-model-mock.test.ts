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
  projectId: "project-real-openai",
  taskRunId: "task-real-openai-1",
  agentRunId: "agent-real-openai-1",
  workspaceId: "workspace-real-openai",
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

test("OpenAI Agents SDK streams a Chat Completions tool call through platform ToolInvoker", async () => {
  const server = await createMockOpenAIServer();
  const provider = new OpenAIProvider({
    apiKey: "deterministic-test-key",
    baseURL: server.baseUrl,
    useResponses: false,
  });
  const model = await provider.getModel("mock-model");
  const adapter = new OpenAIAgentsAdapter({ model, modelFingerprint: "mock-provider:mock-model" });

  const invocations: Array<{ toolName: string; input: unknown }> = [];
  const outcome: ToolOutcome = {
    status: "succeeded",
    value: { name: "fixture-game", version: 1 },
    operationId: "real-openai-operation-1",
  };
  const toolInvoker: ToolInvoker = {
    async invoke(_context, toolName, input) {
      invocations.push({ toolName, input });
      return outcome;
    },
  };
  const emitted: Array<{ kind: string; source: string; payload?: Record<string, unknown> }> = [];

  try {
    const result = await adapter.start({
      context,
      prompt: "Inspect project.json and summarize the project.",
      tools: [readTool],
      toolInvoker,
      emit(event) { emitted.push(event); },
    });

    assert.equal(result.status, "completed", result.error);
    assert.equal(
      result.output,
      "The project manifest was inspected through the platform tool.",
    );
    assert.deepEqual(invocations, [{
      toolName: "workspace.read",
      input: { path: "project.json" },
    }]);
    assert.equal(server.requests.length, 2);
    assert.ok(server.requests.every((request) => request.path.endsWith("/chat/completions")));
    assert.ok(server.requests.every((request) => request.body.stream === true));

    const firstTools = server.requests[0].body.tools as Array<{
      function?: { name?: string };
    }>;
    assert.ok(firstTools.some((tool) => tool.function?.name === "workspace_read"));

    const secondMessages = server.requests[1].body.messages as Array<{
      role?: string;
      content?: string;
    }>;
    assert.ok(secondMessages.some((message) => message.role === "tool"));
    assert.ok(secondMessages.some((message) =>
      message.role === "tool" && message.content?.includes("real-openai-operation-1"),
    ));
    assert.ok(emitted.some((event) => event.kind === "tool.proposed"));
    assert.ok(emitted.some((event) => event.kind === "tool.started"));
    assert.ok(emitted.some((event) => event.kind === "model.delta"));
    assert.ok(emitted.some((event) =>
      event.kind === "tool.completed" &&
      event.source === "tool-runtime" &&
      event.payload?.operationId === "real-openai-operation-1",
    ));
  } finally {
    await adapter.dispose();
    await provider.close();
    await server.close();
  }
});
