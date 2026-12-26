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
    approvalRef: "approval-1",
    planHash: "plan-1",
  };
  const result = await runtime.invoke(approvedContext, "workspace.applyPatch", {
    path: "project.json",
    content: "{}",
  });
  assert.equal(result.status, "succeeded");

  const staleResult = await runtime.invoke({
    ...approvedContext,
    workspaceRevision: "rev-old",
  }, "workspace.applyPatch", {
    path: "project.json",
    content: "{}",
  });
  assert.equal(staleResult.status, "rejected");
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
