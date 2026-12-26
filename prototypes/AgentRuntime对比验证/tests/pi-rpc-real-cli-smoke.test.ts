import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PiRpcProcessClient } from "../src/pi-rpc-process-client.ts";

async function resolvePiCliPath(): Promise<string> {
  const packageEntry = fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"));
  const packageRoot = resolve(dirname(packageEntry), "..");
  const packageJson = JSON.parse(
    await readFile(join(packageRoot, "package.json"), "utf8"),
  ) as { bin?: string | Record<string, string> };
  const binPath = typeof packageJson.bin === "string"
    ? packageJson.bin
    : packageJson.bin?.pi;
  if (!binPath) throw new Error("pi_coding_agent_cli_bin_not_found");
  return resolve(packageRoot, binPath);
}

test("starts the pinned Pi 1.11.0 CLI in restricted RPC mode and shuts it down", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-real-cli-smoke-"));
  const cwd = join(root, "workspace");
  const agentDir = join(root, "agent");
  await mkdir(cwd, { recursive: true });
  await mkdir(agentDir, { recursive: true });
  await mkdir(join(root, "AppData", "Roaming"), { recursive: true });
  await mkdir(join(root, "AppData", "Local"), { recursive: true });

  const extensionPath = fileURLToPath(
    new URL("../extensions/platform-tools.js", import.meta.url),
  );
  const manifest = [{
    sdkName: "workspace_read",
    platformName: "workspace.read",
    description: "Read an authorized fixture file.",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string" } },
      required: ["path"],
      additionalProperties: false,
    },
  }];
  const client = new PiRpcProcessClient({
    modulePath: await resolvePiCliPath(),
    args: [
      "--mode", "rpc",
      "--no-session",
      "--agent-dir", agentDir,
      "--no-approve",
      "--no-builtin-tools",
      "--no-extensions",
      "--no-mcp",
      "--no-skills",
      "--no-prompt-templates",
      "--no-themes",
      "--no-context-files",
      "--extension", extensionPath,
      "--tools", "workspace_read",
      "--provider", "openai",
      "--model", "gpt-4o-mini",
      "--thinking", "off",
      "--append-system-prompt", "Use only explicitly provided platform tools.",
    ],
    cwd,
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
      PLATFORM_TOOL_MANIFEST: JSON.stringify(manifest),
    },
    startupTimeoutMs: 20_000,
    commandTimeoutMs: 20_000,
    shutdownTimeoutMs: 5_000,
  });

  let readyTimer: NodeJS.Timeout | undefined;
  let unsubscribeReady: (() => void) | undefined;
  const ready = new Promise<{ protocolVersion: number; toolNames: string[] }>((resolve, reject) => {
    unsubscribeReady = client.subscribeIpc((message) => {
      if (!message || typeof message !== "object") return;
      const record = message as { type?: string; protocolVersion?: number; toolNames?: string[] };
      if (record.type !== "platform_tools_ready") return;
      if (readyTimer) clearTimeout(readyTimer);
      unsubscribeReady?.();
      resolve({
        protocolVersion: record.protocolVersion ?? 0,
        toolNames: record.toolNames ?? [],
      });
    });
    readyTimer = setTimeout(() => {
      unsubscribeReady?.();
      reject(new Error("real_pi_extension_ready_timeout"));
    }, 20_000);
  });

  try {
    await client.start();
    const extensionReady = await ready;
    assert.equal(extensionReady.protocolVersion, 1);
    assert.deepEqual(extensionReady.toolNames, ["workspace_read"]);
    assert.equal(client.isRunning, true);
    const state = await client.request("get_state");
    const data = state.data as { isStreaming?: boolean } | undefined;
    assert.equal(data?.isStreaming, false);
    const closed = await client.stop();
    assert.equal(closed?.code, 0);
    assert.equal(client.isRunning, false);
  } finally {
    if (readyTimer) clearTimeout(readyTimer);
    unsubscribeReady?.();
    await client.dispose().catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  }
});
