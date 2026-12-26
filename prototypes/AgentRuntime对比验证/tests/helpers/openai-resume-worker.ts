import { readFileSync } from "node:fs";
import { OpenAIProvider } from "@openai/agents";
import { OpenAIAgentsAdapter } from "../../src/openai-agents-adapter.ts";
import type {
  HarnessApprovalDecision,
  HarnessRunSnapshot,
  ToolCallContext,
  ToolDefinition,
  ToolInvoker,
} from "../../src/contracts.ts";

interface Input {
  baseUrl: string;
  snapshot: HarnessRunSnapshot;
  context: ToolCallContext;
  approvalDecisions: HarnessApprovalDecision[];
}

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

async function main(): Promise<void> {
  const input = JSON.parse(readFileSync(0, "utf8")) as Input;
  const provider = new OpenAIProvider({
    apiKey: "deterministic-test-key",
    baseURL: input.baseUrl,
    useResponses: false,
  });
  const model = await provider.getModel("mock-model");
  const adapter = new OpenAIAgentsAdapter({
    model,
    modelFingerprint: "mock-provider:mock-model",
  });
  let invocations = 0;
  const toolInvoker: ToolInvoker = {
    async invoke() {
      invocations += 1;
      return {
        status: "succeeded",
        value: { updated: true, worker: "restarted" },
        operationId: "openai-process-restart-operation-1",
      };
    },
  };

  try {
    const result = await adapter.resume({
      context: input.context,
      prompt: "Update project.json after approval.",
      tools: [writeTool],
      toolInvoker,
      approvalDecisions: input.approvalDecisions,
      emit: () => undefined,
    }, input.snapshot);
    process.stdout.write(JSON.stringify({ result, invocations }));
  } finally {
    await adapter.dispose();
    await provider.close();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
});
