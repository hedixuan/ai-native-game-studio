import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PiRpcHarnessAdapter } from "../src/pi-rpc-harness-adapter.ts";
import type {
  ToolCallContext,
  ToolDefinition,
  ToolInvoker,
  ToolOutcome,
} from "../src/contracts.ts";
import { createMockOpenAIServer } from "./helpers/mock-openai-server.ts";

const context: ToolCallContext = {
  projectId: "project-real-pi-rpc",
  taskRunId: "task-real-pi-rpc-1",
  agentRunId: "agent-real-pi-rpc-1",
  workspaceId: "workspace-real-pi-rpc",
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

async function resolvePiCliPath(): Promise<string> {
  const packageEntry = fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"));
  const packageRoot = resolve(dirname(packageEntry), "..");
  const packageJson = JSON.parse(
    await (await import("node:fs/promises")).readFile(join(packageRoot, "package.json"), "utf8"),
  ) as { bin?: string | Record<string, string> };
  const binPath = typeof packageJson.bin === "string"
    ? packageJson.bin
    : packageJson.bin?.pi;
  if (!binPath) throw new Error("pi_coding_agent_cli_bin_not_found");
  return resolve(packageRoot, binPath);
}

test("real Pi RPC CLI streams a tool call through the IPC bridge to ToolInvoker", async () => {
  const server = await createMockOpenAIServer();
  const root = await mkdtemp(join(tmpdir(), "pi-rpc-real-model-"));
  const cwd = join(root, "workspace");
  const agentDir = join(root, "agent");
  await mkdir(cwd, { recursive: true });
  await mkdir(agentDir, { recursive: true });
  await mkdir(join(root, "AppData", "Roaming"), { recursive: true });
  await mkdir(join(root, "AppData", "Local"), { recursive: true });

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

  const adapter = new PiRpcHarnessAdapter({
    cliPath: await resolvePiCliPath(),
    agentDir,
    provider: "mock",
    modelId: "mock-model",
    env: {
      PATH: process.env.PATH ?? "",
      HOME: root,
      USERPROFILE: root,
      SystemRoot: process.env.SystemRoot,
      WINDIR: process.env.WINDIR,
      ComSpec: process.env.ComSpec,
      PATHEXT: process.env.PATHEXT,
      APPDATA: join(root, "AppData", "Roaming"),
      LOCALAPPDATA: join(root, "AppData", "Local"),
      TEMP: tmpdir(),
      TMP: tmpdir(),
      PI_OFFLINE: "1",
    },
    resolveWorkspacePath: () => cwd,
    thinkingLevel: "off",
    startupTimeoutMs: 20_000,
    commandTimeoutMs: 20_000,
    settleTimeoutMs: 20_000,
    shutdownTimeoutMs: 5_000,
  });

  const invocations: Array<{ toolName: string; input: unknown }> = [];
  const outcome: ToolOutcome = {
    status: "succeeded",
    value: { name: "fixture-game", version: 1 },
    operationId: "real-pi-rpc-operation-1",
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
    assert.ok(server.requests[0].path.endsWith("/chat/completions"));
    assert.ok(server.requests[1].path.endsWith("/chat/completions"));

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
      message.role === "tool" && message.content?.includes("real-pi-rpc-operation-1"),
    ));
    assert.ok(emitted.includes("tool.proposed"));
    assert.ok(emitted.includes("tool.started"));
    assert.ok(emitted.includes("tool.completed"));
  } finally {
    await adapter.dispose().catch(() => undefined);
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});
