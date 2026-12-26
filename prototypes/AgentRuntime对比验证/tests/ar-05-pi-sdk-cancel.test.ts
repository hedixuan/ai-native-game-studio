import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { Api, Model } from "@earendil-works/pi-ai";
import { PiSdkAdapter } from "../src/pi-sdk-adapter.ts";
import type {
  ToolCallContext,
  ToolDefinition,
  ToolInvoker,
  ToolOutcome,
} from "../src/contracts.ts";
import { createMockOpenAIServer } from "./helpers/mock-openai-server.ts";

const context: ToolCallContext = {
  projectId: "project-ar05-pi-sdk",
  taskRunId: "task-ar05-pi-sdk-1",
  agentRunId: "agent-ar05-pi-sdk-1",
  workspaceId: "workspace-ar05-pi-sdk",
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

test("AR-05: Pi SDK cancellation reaches an in-flight ToolInvoker", async () => {
  const server = await createMockOpenAIServer();
  const root = await mkdtemp(join(tmpdir(), "pi-sdk-ar05-"));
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
    assert.ok(model);
    const adapter = new PiSdkAdapter({
      model,
      modelRuntime,
      agentDir,
      resolveWorkspacePath: () => cwd,
      thinkingLevel: "off",
    });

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
            operationId: "ar05-pi-sdk-operation-1",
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
    }
  } finally {
    await modelRuntime.dispose();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});
