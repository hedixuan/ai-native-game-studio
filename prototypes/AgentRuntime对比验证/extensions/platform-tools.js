import { randomUUID } from "node:crypto";
import { Type } from "typebox";

const pending = new Map();
let listenerInstalled = false;

function settlePending(message) {
  if (!message || typeof message !== "object") return;
  if (message.type !== "platform_tool_result" && message.type !== "platform_tool_error") return;
  if (typeof message.id !== "string") return;

  const entry = pending.get(message.id);
  if (!entry) return;
  pending.delete(message.id);
  clearTimeout(entry.timeout);
  entry.signal?.removeEventListener("abort", entry.onAbort);

  if (message.type === "platform_tool_error") {
    entry.reject(new Error(
      typeof message.reason === "string" ? message.reason : "platform_tool_invocation_failed",
    ));
    return;
  }
  entry.resolve(message.outcome);
}

function requestPlatformTool(toolName, input, signal, toolCallId) {
  if (typeof process.send !== "function") {
    return Promise.reject(new Error("platform_tool_bridge_ipc_unavailable"));
  }
  if (signal?.aborted) {
    return Promise.reject(new Error("platform_tool_call_aborted_before_dispatch"));
  }

  const id = randomUUID();
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      const entry = pending.get(id);
      if (!entry) return;
      pending.delete(id);
      clearTimeout(entry.timeout);
      signal?.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      cleanup();
      try {
        process.send?.({ type: "platform_tool_cancel", id, toolName, toolCallId });
      } catch {
        // Cancellation is best-effort; the host still owns operation reconciliation.
      }
      reject(new Error("platform_tool_call_aborted"));
    };
    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error("platform_tool_bridge_timeout"));
    }, 120_000);

    pending.set(id, { resolve, reject, timeout, signal, onAbort });
    signal?.addEventListener("abort", onAbort, { once: true });

    process.send(
      { type: "platform_tool_call", id, toolCallId, toolName, input },
      (error) => {
        if (!error) return;
        cleanup();
        reject(error);
      },
    );
  });
}

export default function registerPlatformTools(pi) {
  if (typeof process.send !== "function") {
    throw new Error("platform_tools_extension_requires_node_ipc");
  }

  if (!listenerInstalled) {
    process.on("message", settlePending);
    const rejectPending = () => {
      for (const [id, entry] of pending) {
        pending.delete(id);
        clearTimeout(entry.timeout);
        entry.signal?.removeEventListener("abort", entry.onAbort);
        entry.reject(new Error("platform_tool_bridge_disconnected"));
      }
    };
    process.on("disconnect", rejectPending);
    process.on("exit", rejectPending);
    listenerInstalled = true;
  }

  const rawManifest = process.env.PLATFORM_TOOL_MANIFEST;
  if (!rawManifest) throw new Error("platform_tool_manifest_missing");

  const manifest = JSON.parse(rawManifest);
  if (!Array.isArray(manifest)) throw new Error("platform_tool_manifest_must_be_array");

  const seen = new Set();
  for (const definition of manifest) {
    if (
      !definition ||
      typeof definition.sdkName !== "string" ||
      typeof definition.platformName !== "string" ||
      typeof definition.description !== "string" ||
      !definition.inputSchema ||
      typeof definition.inputSchema !== "object"
    ) {
      throw new Error("platform_tool_manifest_entry_invalid");
    }
    if (seen.has(definition.sdkName)) throw new Error("platform_tool_manifest_name_collision");
    seen.add(definition.sdkName);

    const parameters = Type.Unsafe(definition.inputSchema);
    pi.registerTool({
      name: definition.sdkName,
      label: definition.platformName,
      description: definition.description,
      parameters,
      async execute(toolCallId, input, signal) {
        const outcome = await requestPlatformTool(definition.platformName, input, signal, toolCallId);
        return {
          content: [{ type: "text", text: JSON.stringify(outcome) }],
          details: {
            status: outcome.status,
            operationId: outcome.operationId,
          },
          isError: outcome.status !== "succeeded",
        };
      },
    });
  }

  process.send(
    { type: "platform_tools_ready", protocolVersion: 1, toolNames: [...seen] },
    (error) => {
      if (error) throw error;
    },
  );
}
