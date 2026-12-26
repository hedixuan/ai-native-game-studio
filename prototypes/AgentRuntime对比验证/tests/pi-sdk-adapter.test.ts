import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import type { Api, Model } from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { EmptyPiResourceLoader, PiSdkAdapter } from "../src/pi-sdk-adapter.ts";
import type {
  ToolCallContext,
  ToolDefinition,
  ToolInvoker,
  ToolOutcome,
} from "../src/contracts.ts";

const context: ToolCallContext = {
  projectId: "project-pi",
  taskRunId: "task-pi-1",
  agentRunId: "agent-pi-1",
  workspaceId: "workspace-pi",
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

async function withPiFixture(
  run: (fixture: {
    cwd: string;
    agentDir: string;
    model: Model<Api>;
    modelRuntime: ModelRuntime;
    faux: ReturnType<typeof fauxProvider>;
  }) => Promise<void>,
) {
  const root = await mkdtemp(join(tmpdir(), "pi-sdk-adapter-"));
  const cwd = join(root, "workspace");
  const agentDir = join(root, "agent");
  await mkdir(cwd, { recursive: true });
  await mkdir(agentDir, { recursive: true });

  const faux = fauxProvider({ tokensPerSecond: 100 });
  const modelRuntime = await ModelRuntime.create({
    authPath: join(agentDir, "auth.json"),
    modelsPath: join(agentDir, "models.json"),
  });
  modelRuntime.registerNativeProvider(faux.provider);
  await modelRuntime.setRuntimeApiKey(faux.provider.id, "fake-test-key");
  try {
    const fauxModel = faux.getModel();
    if (!fauxModel) throw new Error("faux_model_unavailable");
    const model = modelRuntime.getModel(faux.provider.id, fauxModel.id);
    if (!model) throw new Error("faux_model_not_registered_in_runtime");
    await run({ cwd, agentDir, model, modelRuntime, faux });
  } finally {
    await modelRuntime.dispose();
    await rm(root, { recursive: true, force: true });
  }
}

test("empty Pi ResourceLoader exposes no project or user resources", () => {
  const loader = new EmptyPiResourceLoader();
  assert.deepEqual(loader.getExtensions().extensions, []);
  assert.deepEqual(loader.getExtensions().errors, []);
  assert.deepEqual(loader.getSkills().skills, []);
  assert.deepEqual(loader.getPrompts().prompts, []);
  assert.deepEqual(loader.getThemes().themes, []);
  assert.deepEqual(loader.getAgentsFiles().agentsFiles, []);
  assert.equal(loader.getSystemPrompt(), undefined);
  assert.deepEqual(loader.getAppendSystemPromptSources(), []);
});

test("routes Pi custom tool calls only through the platform ToolInvoker", async () => {
  await withPiFixture(async ({ cwd, agentDir, model, modelRuntime, faux }) => {
    faux.setResponses([
      fauxAssistantMessage([
        fauxToolCall("workspace_read", { path: "project.json" }),
      ], { stopReason: "toolUse" }),
      fauxAssistantMessage([fauxText("The project manifest was inspected.")]),
    ]);

    const invocations: Array<{ toolName: string; input: unknown }> = [];
    const toolInvoker: ToolInvoker = {
      async invoke(_context, toolName, input): Promise<ToolOutcome> {
        invocations.push({ toolName, input });
        return {
          status: "succeeded",
          value: { name: "fixture-game" },
          operationId: "pi-operation-1",
        };
      },
    };
    const emitted: Array<{ kind: string; source: string; payload?: Record<string, unknown> }> = [];
    const adapter = new PiSdkAdapter({
      model,
      modelRuntime,
      agentDir,
      resolveWorkspacePath: () => cwd,
      thinkingLevel: "off",
    });

    const result = await adapter.start({
      context,
      prompt: "Inspect the project manifest.",
      tools: [readTool],
      toolInvoker,
      emit(event) { emitted.push(event); },
    });

    assert.equal(result.status, "completed", result.error);
    assert.equal(result.output, "The project manifest was inspected.");
    assert.deepEqual(invocations, [{
      toolName: "workspace.read",
      input: { path: "project.json" },
    }]);
    assert.ok(emitted.some((event) => event.kind === "tool.proposed"));
    assert.ok(emitted.some((event) =>
      event.kind === "tool.completed" &&
      event.source === "tool-runtime" &&
      event.payload?.operationId === "pi-operation-1",
    ));
    assert.equal(adapter.capabilities.processIsolation, "in-process");
    await adapter.dispose();
  });
});

test("does not silently grant built-in tools when the adapter starts", async () => {
  await withPiFixture(async ({ cwd, agentDir, model, modelRuntime, faux }) => {
    faux.setResponses([
      fauxAssistantMessage([fauxText("No tools needed.")]),
    ]);
    const adapter = new PiSdkAdapter({
      model,
      modelRuntime,
      agentDir,
      resolveWorkspacePath: () => cwd,
      thinkingLevel: "off",
    });
    const result = await adapter.start({
      context,
      prompt: "Say hello.",
      tools: [],
      toolInvoker: { async invoke() {
        throw new Error("no_tools_expected");
      } },
      emit() {},
    });

    assert.equal(result.status, "completed");
    await adapter.dispose();
  });
});

test("aborts the Pi session when the platform ToolInvoker throws ambiguously", async () => {
  await withPiFixture(async ({ cwd, agentDir, model, modelRuntime, faux }) => {
    faux.setResponses([
      fauxAssistantMessage([
        fauxToolCall("workspace_read", { path: "project.json" }),
      ], { stopReason: "toolUse" }),
      fauxAssistantMessage([fauxText("This response must not be trusted.")]),
    ]);
    let calls = 0;
    const adapter = new PiSdkAdapter({
      model,
      modelRuntime,
      agentDir,
      resolveWorkspacePath: () => cwd,
      thinkingLevel: "off",
    });
    const result = await adapter.start({
      context,
      prompt: "Inspect the project manifest.",
      tools: [readTool],
      toolInvoker: { async invoke() {
        calls += 1;
        throw new Error("connection_lost_after_dispatch");
      } },
      emit() {},
    });

    assert.equal(result.status, "interrupted", result.error);
    assert.match(result.error ?? "", /tool_runtime_invocation_outcome_unknown/);
    assert.equal(calls, 1);
    await adapter.dispose();
  });
});
