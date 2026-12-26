import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { PiSdkAdapter } from "../src/pi-sdk-adapter.ts";
import type {
  Api,
  Model,
} from "@earendil-works/pi-ai";
import type {
  ToolCallContext,
  ToolDefinition,
  ToolInvoker,
  ToolOutcome,
} from "../src/contracts.ts";
import { createMockOpenAIServer } from "./helpers/mock-openai-server.ts";

const context: ToolCallContext = {
  projectId: "project-real-pi-sdk",
  taskRunId: "task-real-pi-sdk-1",
  agentRunId: "agent-real-pi-sdk-1",
  workspaceId: "workspace-real-pi-sdk",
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

test("Pi SDK streams a real HTTP tool call through the platform ToolInvoker", async () => {
  const server = await createMockOpenAIServer();
  const root = await mkdtemp(join(tmpdir(), "pi-sdk-real-model-"));
  const cwd = join(root, "workspace");
  const agentDir = join(root, "agent");
  await mkdir(cwd, { recursive: true });
  await mkdir(agentDir, { recursive: true });

  await writeFile(join(agentDir, "models.json"), JSON.stringify({
    "$schema": "https://pi.dev/schemas/models.schema.json",
    providers: {
      mock: {
        baseUrl: server.baseUrl,
        api: "openai-completions",
        apiKey: "deterministic-test-key",
        authHeader: true,
        models: [{
          id: "mock-model",
          name: "Deterministic Mock Model",
          contextWindow: 32768,
          maxTokens: 4096,
          input: ["text"],
          reasoning: false,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        }],
      },
    },
  }, null, 2));

  const modelRuntime = await ModelRuntime.create({
    authPath: join(agentDir, "auth.json"),
    modelsPath: join(agentDir, "models.json"),
  });
  try {
    const model = modelRuntime.getModel("mock", "mock-model") as Model<Api> | undefined;
    assert.ok(model, "mock model must be loaded from the host-controlled models.json");

    const adapter = new PiSdkAdapter({
      model,
      modelRuntime,
      agentDir,
      resolveWorkspacePath: () => cwd,
      thinkingLevel: "off",
    });
    const invocations: Array<{ toolName: string; input: unknown }> = [];
    const outcome: ToolOutcome = {
      status: "succeeded",
      value: { name: "fixture-game", version: 1 },
      operationId: "real-pi-sdk-operation-1",
    };
    const toolInvoker: ToolInvoker = {
      async invoke(_context, toolName, input) {
        invocations.push({ toolName, input });
        return outcome;
      },
    };
    const emitted: string[] = [];

    try {
      const result = await adapter.start({
        context,
        prompt: "Inspect project.json and summarize the project.",
        tools: [readTool],
        toolInvoker,
        emit(event) { emitted.push(event.kind); },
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
        message.role === "tool" && message.content?.includes("real-pi-sdk-operation-1"),
      ));
      assert.ok(emitted.includes("tool.proposed"));
      assert.ok(emitted.includes("tool.started"));
      assert.ok(emitted.includes("tool.completed"));
    } finally {
      await adapter.dispose();
    }
  } finally {
    await modelRuntime.dispose();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});
