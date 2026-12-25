import type {
  HarnessAdapter,
  HarnessCapabilities,
  HarnessRunRequest,
  HarnessRunResult,
} from "./contracts.ts";

export class FakeHarness implements HarnessAdapter {
  readonly harnessId = "fake-scripted";
  readonly harnessVersion = "0.1.0";
  readonly capabilities: HarnessCapabilities = {
    streaming: true,
    customTools: true,
    pauseResume: "snapshot",
    cancellation: "native",
    processIsolation: "in-process",
    sessionPersistence: "host-managed",
  };

  #disposed = false;

  async start(request: HarnessRunRequest): Promise<HarnessRunResult> {
    if (this.#disposed) throw new Error("harness_disposed");

    request.emit({
      agentRunId: request.context.agentRunId,
      taskRunId: request.context.taskRunId,
      harnessId: this.harnessId,
      harnessVersion: this.harnessVersion,
      correlationId: request.context.agentRunId,
      source: "harness",
      kind: "run.started",
      payload: { scripted: true },
    });

    const readTool = request.tools.find((tool) => tool.name === "workspace.read");
    if (!readTool) {
      return { status: "failed", error: "required_tool_missing" };
    }

    request.emit({
      agentRunId: request.context.agentRunId,
      taskRunId: request.context.taskRunId,
      harnessId: this.harnessId,
      harnessVersion: this.harnessVersion,
      correlationId: request.context.agentRunId,
      source: "harness",
      kind: "tool.proposed",
      payload: { toolName: "workspace.read" },
    });

    const outcome = await request.toolInvoker.invoke(
      request.context,
      "workspace.read",
      { path: "project.json" },
    );

    request.emit({
      agentRunId: request.context.agentRunId,
      taskRunId: request.context.taskRunId,
      harnessId: this.harnessId,
      harnessVersion: this.harnessVersion,
      correlationId: request.context.agentRunId,
      source: "tool-runtime",
      kind: outcome.status === "succeeded" ? "tool.completed" : "tool.failed",
      payload: { operationId: outcome.operationId, status: outcome.status },
    });

    return outcome.status === "succeeded"
      ? { status: "completed", output: "Read-only fixture inspection completed." }
      : { status: "failed", error: outcome.status };
  }

  async cancel(): Promise<void> {
    this.#disposed = true;
  }

  async dispose(): Promise<void> {
    this.#disposed = true;
  }
}
