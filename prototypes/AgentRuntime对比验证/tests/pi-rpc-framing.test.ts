import test from "node:test";
import assert from "node:assert/strict";
import {
  PiRpcJsonlDecoder,
  PiRpcProtocolError,
} from "../src/pi-rpc-framing.ts";

test("decodes records across arbitrary byte chunks without splitting Unicode separators", () => {
  const input = Buffer.from(
    '{"type":"message_update","text":"first\u2028second\u2029third"}\n{"type":"agent_settled"}\n',
    "utf8",
  );
  const decoder = new PiRpcJsonlDecoder();
  const records = [];

  for (const byte of input) {
    records.push(...decoder.push(Uint8Array.of(byte)));
  }
  decoder.end();

  assert.equal(records.length, 2);
  assert.deepEqual(records[0], {
    type: "message_update",
    text: "first\u2028second\u2029third",
  });
  assert.deepEqual(records[1], { type: "agent_settled" });
});

test("accepts CRLF records", () => {
  const decoder = new PiRpcJsonlDecoder();
  assert.deepEqual(decoder.push(Buffer.from('{"type":"response"}\r\n')), [
    { type: "response" },
  ]);
  decoder.end();
});

test("rejects empty records", () => {
  const decoder = new PiRpcJsonlDecoder();
  assert.throws(
    () => decoder.push(Buffer.from("\n")),
    (error: unknown) => error instanceof PiRpcProtocolError && error.code === "empty_record",
  );
});

test("rejects malformed JSON", () => {
  const decoder = new PiRpcJsonlDecoder();
  assert.throws(
    () => decoder.push(Buffer.from("{not-json}\n")),
    (error: unknown) => error instanceof PiRpcProtocolError && error.code === "invalid_json",
  );
});

test("rejects non-object JSON values", () => {
  const decoder = new PiRpcJsonlDecoder();
  assert.throws(
    () => decoder.push(Buffer.from('"scalar"\n')),
    (error: unknown) => error instanceof PiRpcProtocolError && error.code === "invalid_record",
  );
});

test("enforces the maximum record size before and after framing", () => {
  const decoder = new PiRpcJsonlDecoder(8);
  assert.throws(
    () => decoder.push(Buffer.from('{"long":1}\n')),
    (error: unknown) => error instanceof PiRpcProtocolError && error.code === "record_too_large",
  );

  const pendingDecoder = new PiRpcJsonlDecoder(4);
  assert.throws(
    () => pendingDecoder.push(Buffer.from("12345")),
    (error: unknown) => error instanceof PiRpcProtocolError && error.code === "record_too_large",
  );
});

test("rejects an unterminated final record", () => {
  const decoder = new PiRpcJsonlDecoder();
  decoder.push(Buffer.from('{"type":"agent_settled"}'));
  assert.throws(
    () => decoder.end(),
    (error: unknown) => error instanceof PiRpcProtocolError && error.code === "truncated_record",
  );
});

test("rejects pushes after end", () => {
  const decoder = new PiRpcJsonlDecoder();
  decoder.end();
  assert.throws(() => decoder.push(Buffer.from("{}\n")), /decoder_already_ended/);
});
