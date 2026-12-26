import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PiRpcProcessClient } from "../src/pi-rpc-process-client.ts";

const fakeRpcScript = String.raw`
let buffer = Buffer.alloc(0);
process.stderr.write("fake-pi-rpc-ready\n");
process.stdin.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  while (true) {
    const newline = buffer.indexOf(0x0a);
    if (newline < 0) break;
    const line = buffer.subarray(0, newline);
    buffer = buffer.subarray(newline + 1);
    if (line.length === 0) continue;
    const command = JSON.parse(line.toString("utf8"));
    const respond = (data = {}) => process.stdout.write(JSON.stringify({
      id: command.id,
      type: "response",
      command: command.type,
      success: true,
      data
    }) + "\n");
    if (command.type === "get_state") {
      respond({ isStreaming: false });
    } else if (command.type === "prompt") {
      respond({ disposition: "started" });
      process.stdout.write(JSON.stringify({ type: "agent_settled", aborted: false }) + "\n");
    } else if (command.type === "abort") {
      respond({});
    } else if (command.type === "never") {
      // Deliberately leave the request pending for timeout coverage.
    } else {
      respond({});
    }
  }
});
process.stdin.on("end", () => process.exit(0));
`;

async function withClient(run: (client: PiRpcProcessClient) => Promise<void>) {
  const cwd = await mkdtemp(join(tmpdir(), "pi-rpc-client-"));
  const client = new PiRpcProcessClient({
    command: process.execPath,
    args: ["-e", fakeRpcScript],
    cwd,
    env: { PATH: process.env.PATH ?? "" },
    startupTimeoutMs: 5_000,
    commandTimeoutMs: 5_000,
    settleTimeoutMs: 5_000,
    shutdownTimeoutMs: 2_000,
  });

  try {
    await client.start();
    await run(client);
  } finally {
    await client.dispose().catch(() => undefined);
    await rm(cwd, { recursive: true, force: true });
  }
}

test("starts a child process, correlates RPC responses, and waits for agent_settled", async () => {
  await withClient(async (client) => {
    const events: string[] = [];
    const unsubscribe = client.subscribe((event) => {
      if (typeof event.type === "string") events.push(event.type);
    });
    const result = await client.promptAndWait("Inspect the fixture.");
    unsubscribe();

    assert.equal((result.response.data as { disposition: string }).disposition, "started");
    assert.deepEqual(events, ["agent_settled"]);
    assert.match(client.stderrTail, /fake-pi-rpc-ready/);
    assert.equal(client.isRunning, true);
  });
});

test("times out an RPC command that receives no response", async () => {
  await withClient(async (client) => {
    await assert.rejects(
      client.request("never", {}, 10),
      /rpc_request_timeout:never/,
    );
  });
});

test("gracefully closes stdin before waiting for child process exit", async () => {
  await withClient(async (client) => {
    const closed = await client.stop();
    assert.deepEqual(closed, { code: 0, signal: null });
    assert.equal(client.isRunning, false);
  });
});

test("rejects concurrent promptAndWait calls", async () => {
  await withClient(async (client) => {
    const first = client.promptAndWait("First prompt.");
    await assert.rejects(
      client.promptAndWait("Second prompt."),
      /pi_rpc_prompt_already_active/,
    );
    await first;
  });
});

test("rejects a prompt when the child exits before agent_settled", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "pi-rpc-exit-"));
  const script = String.raw`
let buffer = Buffer.alloc(0);
process.stdin.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  while (true) {
    const newline = buffer.indexOf(0x0a);
    if (newline < 0) break;
    const line = buffer.subarray(0, newline);
    buffer = buffer.subarray(newline + 1);
    if (!line.length) continue;
    const command = JSON.parse(line.toString("utf8"));
    const data = command.type === "get_state"
      ? { isStreaming: false }
      : { disposition: "started" };
    process.stdout.write(JSON.stringify({
      id: command.id,
      type: "response",
      command: command.type,
      success: true,
      data
    }) + "\n");
    if (command.type === "prompt") setTimeout(() => process.exit(2), 20);
  }
});
`;
  const client = new PiRpcProcessClient({
    command: process.execPath,
    args: ["-e", script],
    cwd,
    env: { PATH: process.env.PATH ?? "" },
    startupTimeoutMs: 5_000,
    commandTimeoutMs: 5_000,
    settleTimeoutMs: 5_000,
    shutdownTimeoutMs: 2_000,
  });

  try {
    await client.start();
    await assert.rejects(
      client.promptAndWait("Exit before settle."),
      /pi_rpc_process_closed_before_agent_settled/,
    );
  } finally {
    await client.dispose().catch(() => undefined);
    await rm(cwd, { recursive: true, force: true });
  }
});

test("provides a separate process IPC channel for trusted tool bridges", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "pi-rpc-ipc-"));
  const modulePath = join(cwd, "fake-pi-cli.js");
  await writeFile(modulePath, `
let buffer = Buffer.alloc(0);
process.on("message", (message) => {
  if (message && message.type === "ping") {
    process.send({ type: "pong", id: message.id, payload: message.payload });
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
    if (command.type === "get_state") {
      process.stdout.write(JSON.stringify({
        id: command.id,
        type: "response",
        command: command.type,
        success: true,
        data: { isStreaming: false }
      }) + "\\n");
    }
  }
});
process.stdin.on("end", () => process.exit(0));
`);

  const client = new PiRpcProcessClient({
    modulePath,
    args: [],
    cwd,
    env: { PATH: process.env.PATH ?? "" },
    startupTimeoutMs: 5_000,
    commandTimeoutMs: 5_000,
    shutdownTimeoutMs: 2_000,
  });

  try {
    await client.start();
    const received = new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("ipc_response_timeout")), 2_000);
      const unsubscribe = client.subscribeIpc((message) => {
        const record = message as { type?: string };
        if (record.type === "pong") {
          clearTimeout(timer);
          unsubscribe();
          resolve(message);
        }
      });
    });
    await client.sendIpc({ type: "ping", id: "ipc-1", payload: { safe: true } });
    assert.deepEqual(await received, {
      type: "pong",
      id: "ipc-1",
      payload: { safe: true },
    });
  } finally {
    await client.dispose().catch(() => undefined);
    await rm(cwd, { recursive: true, force: true });
  }
});
