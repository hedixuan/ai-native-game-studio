import { Buffer } from "node:buffer";

export type PiRpcProtocolErrorCode =
  | "record_too_large"
  | "empty_record"
  | "invalid_utf8"
  | "invalid_json"
  | "invalid_record"
  | "truncated_record";

export class PiRpcProtocolError extends Error {
  readonly code: PiRpcProtocolErrorCode;

  constructor(
    code: PiRpcProtocolErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "PiRpcProtocolError";
    this.code = code;
  }
}

/**
 * Incremental JSONL decoder for Pi RPC stdout.
 *
 * Framing is byte-oriented and splits only on LF (0x0A), so UTF-8 encoded
 * U+2028 / U+2029 characters never become accidental record boundaries.
 */
export class PiRpcJsonlDecoder {
  readonly #maxRecordBytes: number;
  #pending = Buffer.alloc(0);
  #ended = false;

  constructor(maxRecordBytes = 1024 * 1024) {
    if (!Number.isSafeInteger(maxRecordBytes) || maxRecordBytes < 1) {
      throw new RangeError("maxRecordBytes_must_be_a_positive_safe_integer");
    }
    this.#maxRecordBytes = maxRecordBytes;
  }

  push(chunk: Uint8Array): Record<string, unknown>[] {
    if (this.#ended) throw new Error("decoder_already_ended");
    if (chunk.byteLength === 0) return [];

    const combined = Buffer.concat([this.#pending, Buffer.from(chunk)]);
    const records: Record<string, unknown>[] = [];
    let start = 0;

    while (true) {
      const newline = combined.indexOf(0x0a, start);
      if (newline < 0) break;

      let end = newline;
      if (end > start && combined[end - 1] === 0x0d) end -= 1;
      const line = combined.subarray(start, end);
      if (line.byteLength > this.#maxRecordBytes) {
        throw new PiRpcProtocolError("record_too_large", "Pi RPC record exceeds configured limit");
      }
      records.push(this.#parseRecord(line));
      start = newline + 1;
    }

    this.#pending = Buffer.from(combined.subarray(start));
    if (this.#pending.byteLength > this.#maxRecordBytes) {
      throw new PiRpcProtocolError("record_too_large", "Pi RPC record exceeds configured limit");
    }
    return records;
  }

  end(): void {
    if (this.#ended) return;
    this.#ended = true;
    if (this.#pending.byteLength !== 0) {
      throw new PiRpcProtocolError(
        "truncated_record",
        "Pi RPC stdout ended with an unterminated JSONL record",
      );
    }
  }

  #parseRecord(line: Uint8Array): Record<string, unknown> {
    if (line.byteLength === 0) {
      throw new PiRpcProtocolError("empty_record", "Pi RPC stdout contains an empty record");
    }

    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(line);
    } catch (error) {
      throw new PiRpcProtocolError("invalid_utf8", "Pi RPC record is not valid UTF-8", { cause: error });
    }

    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch (error) {
      throw new PiRpcProtocolError("invalid_json", "Pi RPC record is not valid JSON", { cause: error });
    }

    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      throw new PiRpcProtocolError("invalid_record", "Pi RPC record must be a JSON object");
    }
    return value as Record<string, unknown>;
  }
}
