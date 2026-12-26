import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PiRpcHarnessAdapter, buildPiRpcCliArgs } from "../src/pi-rpc-harness-adapter.ts";
import type {
  ToolCallContext,
  ToolDefinition,
  ToolInvoker,
  ToolOutcome,
} from "../src/contracts.ts";

const context: ToolCallContext = {
  projectId: "project-rpc-adapter",
  taskRunId: "task-rpc-adapter-1",
  agentRunId: "agent-rpc-adapter-1",
  workspaceId: "workspace-rpc-adapter",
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

const fakePiCli = `
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

const manifest = JSON.parse(process.env.PLATFORM_TOOL_MANIFEST || "[]");
const argsPath = join(process.cwd(), "fake-cli-args.json");
await writeFile(argsPath, JSON.stringify(process.argv.slice(2)));

process.send({
  type: "platform_tools_ready",
  protocolVersion: 1,
  toolNames: process.env.TEST_READY_MISMATCH === "1"
    ? []
    : manifest.map((entry) => entry.sdkName),
});

let buffer = Buffer.alloc(0);
let promptCommand;
process.on("message", (message) => {
  if (!message || typeof message !== "object") return;
  if (message.type === "platform_tool_result") {
    process.stdout.write(JSON.stringify({
      type: "tool_execution_end",
      toolCallId: "tool-call-rpc-1",
      toolName: "workspace_read",
      isError: false
    }) + "\\n");
    process.stdout.write(JSON.stringify({
      type: "message_end",
      message: {
        role: "assistant",
        content: [{ type: "text", text: "The RPC tool bridge completed." }]
      }
    }) + "\\n");
    process.stdout.write(JSON.stringify({ type: "agent_settled", aborted: false }) + "\\n");
  } else if (message.type === "platform_tool_error") {
    process.stdout.write(JSON.stringify({ type: "agent_settled", aborted: false }) + "\\n");
  }
});

process.stdin.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  while (true) {
    const newline = buffer.indexOf(0x0a);
    if (newline < 0) break;
    const line = buffer.subarray(0, newline);
    buffer = buffer.subarray(newline + 1);
    if (!line.length) continue;
    const command = JSON.parse(line.toString("utf8"));
    const respond = (data = {}) => process.stdout.write(JSON.stringify({
      id: command.id,
      type: "response",
      command: command.type,
      success: true,
      data
    }) + "\\n");

    if (command.type === "get_state") {
      respond({ isStreaming: false });
    } else if (command.type === "prompt") {
      promptCommand = command;
      respond({ disposition: "started" });
      process.stdout.write(JSON.stringify({ type: "agent_start" }) + "\\n");
      process.stdout.write(JSON.stringify({
        type: "tool_execution_start",
        toolCallId: "tool-call-rpc-1",
        toolName: "workspace_read"
      }) + "\\n");
      process.send({
        type: "platform_tool_call",
        id: "bridge-call-rpc-1",
        toolCallId: "tool-call-rpc-1",
        toolName: manifest[0]?.platformName ?? "workspace.read",
        input: { path: "project.json" }
      });
    } else if (command.type === "abort") {
      respond({});
    }
  }
});
process.stdin.on("end", () => process.exit(0));
`;

async function withFixture(
  run: (fixture: { cwd: string; agentDir: string; cliPath: string }) => Promise<void>,
  env: Record<string, string> = {},
) {
  const root = await mkdtemp(join(tmpdir(), "pi-rpc-harness-adapter-"));
  const cwd = join(root, "workspace");
  const agentDir = join(root, "agent");
  const cliPath = join(root, "fake-pi-cli.js");
  await mkdir(cwd, { recursive: true });
  await mkdir(agentDir, { recursive: true });
  await writeFile(cliPath, fakePiCli);

  try {
    await run({ cwd, agentDir, cliPath });
    const args = JSON.parse(await readFile(join(cwd, "fake-cli-args.json"), "utf8")) as string[];
    if (args.length > 0) {
      assert.ok(args.includes("--mode"));
      assert.ok(args.includes("rpc"));
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function createAdapter(
  fixture: { cwd: string; agentDir: string; cliPath: string },
  env: Record<string, string> = {},
) {
  return new PiRpcHarnessAdapter({
    cliPath: fixture.cliPath,
    agentDir: fixture.agentDir,
    provider: "faux",
    modelId: "faux-test-model",
    env: {
      PATH: process.env.PATH ?? "",
      ...env,
    },
    resolveWorkspacePath: () => fixture.cwd,
    thinkingLevel: "off",
    startupTimeoutMs: 5_000,
    commandTimeoutMs: 5_000,
    settleTimeoutMs: 5_000,
    shutdownTimeoutMs: 2_000,
  });
}

test("builds a fail-closed Pi CLI argument allowlist", () => {
  const args = buildPiRpcCliArgs({
    agentDir: "/managed/pi-agent",
    provider: "faux",
    modelId: "faux-model",
    thinkingLevel: "off",
    extensionPath: "/managed/platform-tools.js",
    toolNames: ["workspace_read"],
  });

  for (const flag of [
    "--mode", "rpc",
    "--no-session",
    "--agent-dir", "/managed/pi-agent",
    "--no-approve",
    "--no-builtin-tools",
    "--no-extensions",
    "--no-mcp",
    "--no-skills",
    "--no-prompt-templates",
    "--no-themes",
    "--no-context-files",
    "--extension", "/managed/platform-tools.js",
    "--tools", "workspace_read",
  ]) {
    assert.ok(args.includes(flag), `missing Pi CLI safety argument: ${flag}`);
  }
  assert.ok(args.includes("--provider"));
  assert.ok(args.includes("--model"));
  assert.ok(args.includes("--append-system-prompt"));
});

test("starts Pi RPC with a pinned extension and bridges tool calls to ToolInvoker", async () => {
  await withFixture(async (fixture) => {
    const adapter = createAdapter(fixture);
    const invocations: Array<{ toolName: string; input: unknown }> = [];
    const outcome: ToolOutcome = {
      status: "succeeded",
      value: { name: "fixture-game" },
      operationId: "rpc-adapter-operation-1",
    };
    const toolInvoker: ToolInvoker = {
      async invoke(_context, toolName, input) {
        invocations.push({ toolName, input });
        return outcome;
      },
    };
    const emitted: Array<{ kind: string; source: string; payload?: Record<string, unknown> }> = [];

    const result = await adapter.start({
      context,
      prompt: "Inspect the project manifest.",
      tools: [readTool],
      toolInvoker,
      emit(event) { emitted.push(event); },
    });

    assert.equal(result.status, "completed", result.error);
    assert.equal(result.output, "The RPC tool bridge completed.");
    assert.deepEqual(invocations, [{
      toolName: "workspace.read",
      input: { path: "project.json" },
    }]);
    assert.ok(emitted.some((event) => event.kind === "tool.proposed"));
    assert.ok(emitted.some((event) =>
      event.kind === "tool.completed" &&
      event.source === "tool-runtime" &&
      event.payload?.operationId === "rpc-adapter-operation-1",
    ));
    assert.equal(adapter.capabilities.processIsolation, "child-process");
    await adapter.dispose();
  });
});

test("fails closed when the loaded extension reports a different tool allowlist", async () => {
  await withFixture(async (fixture) => {
    const adapter = createAdapter(fixture, { TEST_READY_MISMATCH: "1" });
    let invocations = 0;
    const result = await adapter.start({
      context,
      prompt: "Do not run without the exact tool allowlist.",
      tools: [readTool],
      toolInvoker: { async invoke() {
        invocations += 1;
        throw new Error("must_not_dispatch");
      } },
      emit() {},
    });

    assert.equal(result.status, "failed");
    assert.match(result.error ?? "", /pi_rpc_platform_tool_allowlist_mismatch/);
    assert.equal(invocations, 0);
    await adapter.dispose();
  });
});
