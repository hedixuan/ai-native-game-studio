import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { OpenAIProvider } from "@openai/agents";
import { OpenAIAgentsAdapter } from "../src/openai-agents-adapter.ts";
import { FakeToolRuntime } from "../src/fake-tool-runtime.ts";
import type {
  ToolCallContext,
  ToolDefinition,
  ToolInvoker,
  ToolOutcome,
} from "../src/contracts.ts";
import { createMockOpenAIServer } from "./helpers/mock-openai-server.ts";

const context: ToolCallContext = {
  projectId: "project-openai-approval",
  taskRunId: "task-openai-approval-1",
  agentRunId: "agent-openai-approval-1",
  workspaceId: "workspace-openai-approval",
};

const writeTool: ToolDefinition<{ path: string; content: string }> = {
  name: "workspace.write",
  risk: "R2",
  description: "Write a file after explicit platform approval.",
  inputSchema: {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    type: "object",
    properties: {
      path: { type: "string" },
      content: { type: "string" },
    },
    required: ["path", "content"],
    additionalProperties: false,
  },
  parseInput(value) {
    if (
      typeof value !== "object" ||
      value === null ||
      !("path" in value) ||
      typeof value.path !== "string" ||
      !("content" in value) ||
      typeof value.content !== "string"
    ) {
      throw new Error("invalid_input");
    }
    return { path: value.path, content: value.content };
  },
};

async function createHarness(finalText: string) {
  const server = await createMockOpenAIServer({
    toolName: "workspace_write",
    toolArguments: {
      path: "project.json",
      content: '{"name":"approved-game"}',
    },
    finalText,
  });
  const provider = new OpenAIProvider({
    apiKey: "deterministic-test-key",
    baseURL: server.baseUrl,
    useResponses: false,
  });
  const model = await provider.getModel("mock-model");
  const adapter = new OpenAIAgentsAdapter({
    model,
    modelFingerprint: "mock-provider:mock-model",
  });
  return { server, provider, adapter };
}

function makeRequest(
  toolInvoker: ToolInvoker,
  emit: (event: {
    kind: string;
    source: string;
    payload?: Record<string, unknown>;
  }) => void,
  approvalDecisions?: Array<{
    toolCallId: string;
    decision: "approve" | "reject";
    approvalRef?: string;
    planHash?: string;
    workspaceRevision?: string;
  }>,
) {
  return {
    context,
    prompt: "Update project.json with the approved project name.",
    tools: [writeTool],
    toolInvoker,
    approvalDecisions,
    emit,
  };
}

test("pauses an R2 tool before execution and resumes only after platform approval", async () => {
  const finalText = "The project file was updated after approval.";
  const { server, provider, adapter } = await createHarness(finalText);
  const invocations: Array<{
    context: ToolCallContext;
    toolName: string;
    input: unknown;
    signal?: AbortSignal;
  }> = [];
  const outcome: ToolOutcome = {
    status: "succeeded",
    value: { updated: true },
    operationId: "openai-approved-operation-1",
  };
  const toolInvoker: ToolInvoker = {
    async invoke(invocationContext, toolName, input, signal) {
      invocations.push({ context: invocationContext, toolName, input, signal });
      return outcome;
    },
  };
  const events: Array<{ kind: string; source: string; payload?: Record<string, unknown> }> = [];
  const emit = (event: typeof events[number]) => events.push(event);

  try {
    const paused = await adapter.start(makeRequest(toolInvoker, emit));

    assert.equal(paused.status, "paused");
    assert.equal(invocations.length, 0);
    assert.equal(paused.approvalRequests?.length, 1);
    assert.deepEqual(paused.approvalRequests?.[0], {
      toolCallId: "call_mock_1",
      toolName: "workspace.write",
      arguments: JSON.stringify({
        path: "project.json",
        content: '{"name":"approved-game"}',
      }),
      risk: "R2",
    });
    assert.ok(paused.snapshot?.opaqueState);
    assert.ok(events.some((event) => event.kind === "run.paused"));

    const resumed = await adapter.resume(
      makeRequest(toolInvoker, emit, [{
        toolCallId: "call_mock_1",
        decision: "approve",
        approvalRef: "approval-openai-1",
        planHash: "plan-hash-1",
        workspaceRevision: "revision-1",
      }]),
      paused.snapshot!,
    );

    assert.equal(resumed.status, "completed", resumed.error);
    assert.equal(resumed.output, finalText);
    assert.equal(invocations.length, 1);
    assert.equal(invocations[0].toolName, "workspace.write");
    assert.deepEqual(invocations[0].context, {
      ...context,
      toolCallId: "call_mock_1",
      approvalRef: "approval-openai-1",
      planHash: "plan-hash-1",
      workspaceRevision: "revision-1",
    });
    assert.equal(invocations[0].signal?.aborted, false);
    assert.ok(events.some((event) =>
      event.kind === "tool.authorization.decided" &&
      event.payload?.decision === "approve",
    ));
    assert.ok(events.some((event) =>
      event.kind === "tool.completed" &&
      event.payload?.operationId === "openai-approved-operation-1",
    ));
    assert.equal(server.requests.length, 2);
    const secondMessages = server.requests[1].body.messages as Array<{ role?: string }>;
    assert.ok(secondMessages.some((message) => message.role === "tool"));
  } finally {
    await adapter.dispose();
    await provider.close();
    await server.close();
  }
});

test("rejects an approval in RunState without invoking the platform tool", async () => {
  const finalText = "The platform rejected the requested change.";
  const { server, provider, adapter } = await createHarness(finalText);
  let invocations = 0;
  const toolInvoker: ToolInvoker = {
    async invoke() {
      invocations += 1;
      return {
        status: "succeeded",
        value: null,
        operationId: "must-not-run",
      };
    },
  };
  const events: Array<{ kind: string; source: string; payload?: Record<string, unknown> }> = [];
  const emit = (event: typeof events[number]) => events.push(event);

  try {
    const paused = await adapter.start(makeRequest(toolInvoker, emit));
    assert.equal(paused.status, "paused");
    assert.equal(invocations, 0);

    const resumed = await adapter.resume(
      makeRequest(toolInvoker, emit, [{
        toolCallId: "call_mock_1",
        decision: "reject",
      }]),
      paused.snapshot!,
    );

    assert.equal(resumed.status, "completed", resumed.error);
    assert.equal(resumed.output, finalText);
    assert.equal(invocations, 0);
    assert.ok(events.some((event) =>
      event.kind === "tool.authorization.decided" &&
      event.payload?.decision === "reject",
    ));
    assert.equal(server.requests.length, 2);
  } finally {
    await adapter.dispose();
    await provider.close();
    await server.close();
  }
});

test("fails closed when approval decisions omit the platform approval reference", async () => {
  const { server, provider, adapter } = await createHarness("This should not run.");
  let invocations = 0;
  const toolInvoker: ToolInvoker = {
    async invoke() {
      invocations += 1;
      return {
        status: "succeeded",
        value: null,
        operationId: "must-not-run",
      };
    },
  };

  try {
    const paused = await adapter.start(makeRequest(toolInvoker, () => undefined));
    assert.equal(paused.status, "paused");

    const resumed = await adapter.resume(
      makeRequest(toolInvoker, () => undefined, [{
        toolCallId: "call_mock_1",
        decision: "approve",
      }]),
      paused.snapshot!,
    );

    assert.equal(resumed.status, "failed");
    assert.match(resumed.error ?? "", /approval_reference_required/);
    assert.equal(invocations, 0);
  } finally {
    await adapter.dispose();
    await provider.close();
    await server.close();
  }
});

test("restores a JSON-serialized RunState snapshot in a new adapter instance", async () => {
  const finalText = "The project file was updated after worker restart.";
  const { server, provider, adapter: firstAdapter } = await createHarness(finalText);
  let invocations = 0;
  const toolInvoker: ToolInvoker = {
    async invoke() {
      invocations += 1;
      return {
        status: "succeeded",
        value: { updated: true },
        operationId: "openai-restart-operation-1",
      };
    },
  };

  let secondAdapter: OpenAIAgentsAdapter | undefined;
  try {
    const paused = await firstAdapter.start(makeRequest(toolInvoker, () => undefined));
    assert.equal(paused.status, "paused");
    assert.ok(paused.snapshot);
    const persistedSnapshot = JSON.parse(JSON.stringify(paused.snapshot)) as NonNullable<typeof paused.snapshot>;

    await firstAdapter.dispose();
    secondAdapter = new OpenAIAgentsAdapter({
      model: await provider.getModel("mock-model"),
      modelFingerprint: "mock-provider:mock-model",
    });

    const resumed = await secondAdapter.resume(
      makeRequest(toolInvoker, () => undefined, [{
        toolCallId: "call_mock_1",
        decision: "approve",
        approvalRef: "approval-after-restart",
        planHash: "plan-after-restart",
        workspaceRevision: "revision-after-restart",
      }]),
      persistedSnapshot,
    );

    assert.equal(resumed.status, "completed", resumed.error);
    assert.equal(resumed.output, finalText);
    assert.equal(invocations, 1);
    assert.equal(server.requests.length, 2);
  } finally {
    await firstAdapter.dispose();
    await secondAdapter?.dispose();
    await provider.close();
    await server.close();
  }
});

test("rejects a serialized RunState snapshot bound to a different project", async () => {
  const { server, provider, adapter } = await createHarness("Should not resume.");
  let invocations = 0;
  const toolInvoker: ToolInvoker = {
    async invoke() {
      invocations += 1;
      return {
        status: "succeeded",
        value: null,
        operationId: "must-not-run",
      };
    },
  };

  try {
    const paused = await adapter.start(makeRequest(toolInvoker, () => undefined));
    assert.equal(paused.status, "paused");
    const tampered = {
      ...paused.snapshot!,
      projectId: "another-project",
    };

    const resumed = await adapter.resume(
      makeRequest(toolInvoker, () => undefined),
      tampered,
    );

    assert.equal(resumed.status, "failed");
    assert.match(resumed.error ?? "", /snapshot_ownership_mismatch/);
    assert.equal(invocations, 0);
    assert.equal(server.requests.length, 1);
  } finally {
    await adapter.dispose();
    await provider.close();
    await server.close();
  }
});

test("documents that a RunState snapshot is replayable and requires platform one-time approval consumption", async () => {
  const { server, provider, adapter } = await createHarness("The model completed.");
  const operationIds = ["replay-operation-1", "replay-operation-2"];
  let invocations = 0;
  const toolInvoker: ToolInvoker = {
    async invoke() {
      const index = invocations++;
      return {
        status: "succeeded",
        value: { invocation: index + 1 },
        operationId: operationIds[index] ?? "unexpected-replay",
      };
    },
  };
  const approval = [{
    toolCallId: "call_mock_1",
    decision: "approve" as const,
    approvalRef: "single-use-approval-ref",
    planHash: "plan-replay",
    workspaceRevision: "revision-replay",
  }];

  try {
    const paused = await adapter.start(makeRequest(toolInvoker, () => undefined));
    assert.equal(paused.status, "paused");
    const persistedSnapshot = JSON.parse(JSON.stringify(paused.snapshot!)) as NonNullable<typeof paused.snapshot>;

    const firstResume = await adapter.resume(
      makeRequest(toolInvoker, () => undefined, approval),
      persistedSnapshot,
    );
    assert.equal(firstResume.status, "completed");
    assert.equal(invocations, 1);

    // RunState serialization is not a one-time token. Replaying the same snapshot
    // can re-enter the tool callback; the platform Approval / Operation stores
    // must atomically consume approvalRef and deduplicate the operation.
    const replay = await adapter.resume(
      makeRequest(toolInvoker, () => undefined, approval),
      persistedSnapshot,
    );
    assert.equal(replay.status, "completed");
    assert.equal(invocations, 2);
    assert.equal(server.requests.length, 3);
  } finally {
    await adapter.dispose();
    await provider.close();
    await server.close();
  }
});

test("platform Tool Runtime consumes approval once and deduplicates a replayed snapshot", async () => {
  const { server, provider, adapter } = await createHarness("The approved operation is complete.");
  const runtime = new FakeToolRuntime(
    [writeTool],
    {
      allowedProjectIds: new Set([context.projectId]),
      allowedTools: new Set(["workspace.write"]),
      currentWorkspaceRevision: "revision-replay-protected",
      validApprovals: new Set(["approval-replay-protected"]),
      validPlanHashes: new Set(["plan-replay-protected"]),
    },
  );
  const approval = [{
    toolCallId: "call_mock_1",
    decision: "approve" as const,
    approvalRef: "approval-replay-protected",
    planHash: "plan-replay-protected",
    workspaceRevision: "revision-replay-protected",
  }];

  try {
    const paused = await adapter.start(makeRequest(runtime, () => undefined));
    assert.equal(paused.status, "paused");
    const snapshot = JSON.parse(JSON.stringify(paused.snapshot!)) as NonNullable<typeof paused.snapshot>;

    const first = await adapter.resume(
      makeRequest(runtime, () => undefined, approval),
      snapshot,
    );
    assert.equal(first.status, "completed", first.error);
    assert.equal(runtime.operations.length, 1);
    assert.equal(runtime.operations[0].status, "succeeded");

    const replay = await adapter.resume(
      makeRequest(runtime, () => undefined, approval),
      snapshot,
    );
    assert.equal(replay.status, "completed", replay.error);
    assert.equal(runtime.operations.length, 1);
    assert.equal(runtime.operations[0].status, "succeeded");
    assert.equal(server.requests.length, 3);
  } finally {
    await adapter.dispose();
    await provider.close();
    await server.close();
  }
});

test("restores a persisted RunState snapshot in a separate Node.js worker process", async () => {
  const finalText = "The project file was updated after worker restart.";
  const { server, provider, adapter } = await createHarness(finalText);

  try {
    const paused = await adapter.start(makeRequest({
      async invoke() {
        throw new Error("approval_must_pause_before_tool_dispatch");
      },
    }, () => undefined));
    assert.equal(paused.status, "paused");
    const persistedSnapshot = JSON.parse(JSON.stringify(paused.snapshot!)) as NonNullable<typeof paused.snapshot>;

    // Simulate the original worker going away before approval is granted.
    await adapter.dispose();
    await provider.close();

    const workerPath = fileURLToPath(
      new URL("./helpers/openai-resume-worker.ts", import.meta.url),
    );
    const child = spawn(process.execPath, [
      "--experimental-strip-types",
      workerPath,
    ], {
      cwd: process.cwd(),
      env: process.env,
      stdio: ["pipe", "pipe", "pipe"],
    });

    const childResult = await new Promise<{
      code: number | null;
      stdout: string;
      stderr: string;
    }>((resolve, reject) => {
      let stdout = "";
      let stderr = "";
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error("resume_worker_timeout"));
      }, 20_000);
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => { stdout += chunk; });
      child.stderr.on("data", (chunk: string) => { stderr += chunk; });
      child.once("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.once("close", (code) => {
        clearTimeout(timer);
        resolve({ code, stdout, stderr });
      });
      child.stdin.end(JSON.stringify({
        baseUrl: server.baseUrl,
        snapshot: persistedSnapshot,
        context,
        approvalDecisions: [{
          toolCallId: "call_mock_1",
          decision: "approve",
          approvalRef: "approval-after-process-restart",
          planHash: "plan-after-process-restart",
          workspaceRevision: "revision-after-process-restart",
        }],
      }));
    });

    assert.equal(childResult.code, 0, childResult.stderr);
    const payload = JSON.parse(childResult.stdout) as {
      result: { status: string; output?: string; error?: string };
      invocations: number;
    };
    assert.equal(payload.result.status, "completed", payload.result.error);
    assert.equal(payload.result.output, finalText);
    assert.equal(payload.invocations, 1);
    assert.equal(server.requests.length, 2);
  } finally {
    await adapter.dispose();
    await provider.close();
    await server.close();
  }
});
