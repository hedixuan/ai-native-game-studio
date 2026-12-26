import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export interface MockOpenAIRequest {
  path: string;
  body: Record<string, unknown>;
  authorization?: string;
}

export interface MockOpenAIServer {
  baseUrl: string;
  requests: MockOpenAIRequest[];
  close(): Promise<void>;
}

export interface MockOpenAIServerOptions {
  toolName?: string;
  toolArguments?: Record<string, unknown>;
  toolCalls?: Array<{ name: string; arguments: Record<string, unknown> }>;
  finalText?: string;
}

function getToolCalls(options: MockOpenAIServerOptions) {
  return options.toolCalls ?? [{
    name: options.toolName ?? "workspace_read",
    arguments: options.toolArguments ?? { path: "project.json" },
  }];
}

function writeSse(response: import("node:http").ServerResponse, payload: unknown): void {
  response.write(`data: ${JSON.stringify(payload)}\n\n`);
}

function streamToolCall(
  response: import("node:http").ServerResponse,
  options: MockOpenAIServerOptions,
  callIndex: number,
): void {
  const call = getToolCalls(options)[callIndex];
  if (!call) throw new Error("mock_tool_call_index_out_of_range");
  const base = {
    id: `chatcmpl-mock-${callIndex + 1}`,
    object: "chat.completion.chunk",
    created: 1_800_000_000,
    model: "mock-model",
  };
  writeSse(response, {
    ...base,
    choices: [{
      index: 0,
      delta: {
        role: "assistant",
        tool_calls: [{
          index: 0,
          id: `call_mock_${callIndex + 1}`,
          type: "function",
          function: {
            name: call.name,
            arguments: JSON.stringify(call.arguments),
          },
        }],
      },
      finish_reason: null,
    }],
  });
  writeSse(response, {
    ...base,
    choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
  });
  writeSse(response, {
    ...base,
    choices: [],
    usage: { prompt_tokens: 12, completion_tokens: 5, total_tokens: 17 },
  });
  response.write("data: [DONE]\n\n");
}

function streamFinalText(
  response: import("node:http").ServerResponse,
  options: MockOpenAIServerOptions,
): void {
  const base = {
    id: "chatcmpl-mock-2",
    object: "chat.completion.chunk",
    created: 1_800_000_001,
    model: "mock-model",
  };
  writeSse(response, {
    ...base,
    choices: [{
      index: 0,
      delta: {
        role: "assistant",
        content: options.finalText ?? "The project manifest was inspected through the platform tool.",
      },
      finish_reason: null,
    }],
  });
  writeSse(response, {
    ...base,
    choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
  });
  writeSse(response, {
    ...base,
    choices: [],
    usage: { prompt_tokens: 24, completion_tokens: 12, total_tokens: 36 },
  });
  response.write("data: [DONE]\n\n");
}

export async function createMockOpenAIServer(
  options: MockOpenAIServerOptions = {},
): Promise<MockOpenAIServer> {
  const requests: MockOpenAIRequest[] = [];
  const server: Server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
    } catch {
      response.writeHead(400, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message: "invalid_json" } }));
      return;
    }

    requests.push({
      path: request.url ?? "",
      body,
      authorization: request.headers.authorization,
    });

    if (request.method !== "POST" || !request.url?.endsWith("/chat/completions")) {
      response.writeHead(404, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message: "not_found" } }));
      return;
    }

    if (body.stream === true) {
      response.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
      });
      const callIndex = requests.length - 1;
      if (callIndex < getToolCalls(options).length) {
        streamToolCall(response, options, callIndex);
      } else {
        streamFinalText(response, options);
      }
      response.end();
      return;
    }

    response.writeHead(200, { "content-type": "application/json" });
    const callIndex = requests.length - 1;
    const toolCalls = getToolCalls(options);
    const base = {
      id: `chatcmpl-mock-${callIndex + 1}`,
      object: "chat.completion",
      created: 1_800_000_000 + callIndex,
      model: "mock-model",
    };
    const call = toolCalls[callIndex];
    const completion = call
      ? {
          ...base,
          choices: [{
            index: 0,
            message: {
              role: "assistant",
              tool_calls: [{
                id: `call_mock_${callIndex + 1}`,
                type: "function",
                function: {
                  name: call.name,
                  arguments: JSON.stringify(call.arguments),
                },
              }],
            },
            finish_reason: "tool_calls",
          }],
          usage: { prompt_tokens: 12, completion_tokens: 5, total_tokens: 17 },
        }
      : {
          ...base,
          choices: [{
            index: 0,
            message: {
              role: "assistant",
              content: options.finalText ?? "The project manifest was inspected through the platform tool.",
            },
            finish_reason: "stop",
          }],
          usage: { prompt_tokens: 24, completion_tokens: 12, total_tokens: 36 },
        };
    response.end(JSON.stringify(completion));
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });

  const address = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    requests,
    close: () => new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    }),
  };
}
