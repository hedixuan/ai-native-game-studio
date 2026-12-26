import test from "node:test";
import assert from "node:assert/strict";
import { FakeToolRuntime } from "../src/fake-tool-runtime.ts";
import { FakeHarness } from "../src/fake-harness.ts";
import type { ToolCallContext, ToolDefinition } from "../src/contracts.ts";

const readTool: ToolDefinition<{ path: string }> = {
  name: "workspace.read",
  risk: "R0",
  description: "Read a fixture path",
  inputSchema: {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    type: "object",
    properties: { path: { type: "string" } },
    required: ["path"],
    additionalProperties: false,
  },
  parseInput(value) {
    if (!value || typeof value !== "object" || !("path" in value)) {
      throw new Error("invalid_input");
    }
    return value as { path: string };
  },
};

const writeTool: ToolDefinition<{ path: string; content: string }> = {
  name: "workspace.applyPatch",
  risk: "R2",
  description: "Apply an approved patch to the fixture",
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
    if (!value || typeof value !== "object" || !("path" in value) || !("content" in value)) {
      throw new Error("invalid_input");
    }
    return value as { path: string; content: string };
  },
};

const context: ToolCallContext = {
  projectId: "project-a",
  taskRunId: "task-1",
  agentRunId: "agent-1",
  workspaceId: "workspace-a",
  workspaceRevision: "rev-1",
};

function createRuntime() {
  return new FakeToolRuntime(
    [readTool, writeTool],
    {
      allowedProjectIds: new Set(["project-a"]),
      allowedTools: new Set(["workspace.read", "workspace.applyPatch"]),
      currentWorkspaceRevision: "rev-1",
      validApprovals: new Set(["approval-1"]),
      validPlanHashes: new Set(["plan-1"]),
    },
  );
}

test("read-only tool can run within the authorized project", async () => {
  const runtime = createRuntime();
  const result = await runtime.invoke(context, "workspace.read", { path: "project.json" });
  assert.equal(result.status, "succeeded");
});

test("unregistered tool is rejected by platform runtime", async () => {
  const runtime = createRuntime();
  const result = await runtime.invoke(context, "secrets.dump", {});
  assert.equal(result.status, "rejected");
});

test("write tool is rejected without platform approval", async () => {
  const runtime = createRuntime();
  const result = await runtime.invoke(context, "workspace.applyPatch", {
    path: "project.json",
    content: "{}",
  });
  assert.equal(result.status, "rejected");
});

test("write tool requires matching plan and current workspace revision", async () => {
  const runtime = createRuntime();
  const approvedContext = {
    ...context,
    toolCallId: "call-write-1",
    approvalRef: "approval-1",
    planHash: "plan-1",
  };
  const result = await runtime.invoke(approvedContext, "workspace.applyPatch", {
    path: "project.json",
    content: "{}",
  });
  assert.equal(result.status, "succeeded");

  const staleRuntime = createRuntime();
  const staleResult = await staleRuntime.invoke({
    ...approvedContext,
    toolCallId: "call-write-stale",
    workspaceRevision: "rev-old",
  }, "workspace.applyPatch", {
    path: "project.json",
    content: "{}",
  });
  assert.equal(staleResult.status, "rejected");
  if (staleResult.status === "rejected") {
    assert.equal(staleResult.reason, "workspace_revision_stale");
  }

  const replay = await runtime.invoke({
    ...approvedContext,
    toolCallId: "call-write-replay",
  }, "workspace.applyPatch", {
    path: "project.json",
    content: "{}",
  });
  assert.equal(replay.status, "rejected");
  if (replay.status === "rejected") {
    assert.equal(replay.reason, "approval_already_consumed");
  }
});

test("fake harness routes tool requests through the tool runtime", async () => {
  const runtime = createRuntime();
  const harness = new FakeHarness();
  const emitted: string[] = [];
  const result = await harness.start({
    context,
    prompt: "Inspect the project.",
    tools: [readTool],
    toolInvoker: runtime,
    emit(event) { emitted.push(event.kind); },
  });
  assert.equal(result.status, "completed");
  assert.deepEqual(emitted, ["run.started", "tool.proposed", "tool.completed"]);
  await harness.dispose();
});

test("does not dispatch a platform tool when its cancellation signal is already aborted", async () => {
  const runtime = createRuntime();
  const controller = new AbortController();
  controller.abort("cancelled_before_dispatch");

  const outcome = await runtime.invoke(
    context,
    "workspace.read",
    { path: "project.json" },
    controller.signal,
  );

  assert.equal(outcome.status, "rejected");
  if (outcome.status === "rejected") {
    assert.equal(outcome.reason, "tool_invocation_cancelled_before_dispatch");
  }
  assert.equal(runtime.operations.length, 1);
  assert.equal(runtime.operations[0].status, "rejected");
});

test("same toolCallId returns the recorded outcome without redispatch", async () => {
  const runtime = createRuntime();
  const operationContext = {
    ...context,
    toolCallId: "call-idempotent-read",
  };
  const first = await runtime.invoke(operationContext, "workspace.read", {
    path: "project.json",
  });
  const retry = await runtime.invoke(operationContext, "workspace.read", {
    path: "project.json",
  });

  assert.deepEqual(retry, first);
  assert.equal(runtime.operations.length, 1);
});

test("same toolCallId with different arguments is rejected as an idempotency conflict", async () => {
  const runtime = createRuntime();
  const operationContext = {
    ...context,
    toolCallId: "call-idempotency-conflict",
  };
  await runtime.invoke(operationContext, "workspace.read", {
    path: "project.json",
  });
  const conflict = await runtime.invoke(operationContext, "workspace.read", {
    path: "secrets.json",
  });

  assert.equal(conflict.status, "rejected");
  if (conflict.status === "rejected") {
    assert.equal(conflict.reason, "idempotency_key_conflict");
  }
  assert.equal(runtime.operations.length, 1);
});

test("high-risk tool requires a stable toolCallId for idempotent dispatch", async () => {
  const runtime = createRuntime();
  const result = await runtime.invoke({
    ...context,
    approvalRef: "approval-1",
    planHash: "plan-1",
  }, "workspace.applyPatch", {
    path: "project.json",
    content: "{}",
  });

  assert.equal(result.status, "rejected");
  if (result.status === "rejected") {
    assert.equal(result.reason, "tool_call_id_required");
  }
});
