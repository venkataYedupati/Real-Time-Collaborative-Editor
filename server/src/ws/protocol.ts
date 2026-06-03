import type { RawData } from "ws";
import WebSocket from "ws";

export enum MessageType {
  SyncState = 0,
  Update = 1,
  Awareness = 2,
  Saved = 3,
  Error = 4
}

export type DecodedMessage = {
  type: MessageType;
  payload: Uint8Array;
};

export function encodeMessage(type: MessageType, payload: Uint8Array): Buffer {
  const message = Buffer.allocUnsafe(payload.byteLength + 1);
  message[0] = type;
  Buffer.from(payload).copy(message, 1);
  return message;
}

export function encodeJsonMessage(type: MessageType, value: unknown): Buffer {
  return encodeMessage(type, new TextEncoder().encode(JSON.stringify(value)));
}

export function decodeMessage(data: RawData): DecodedMessage {
  const buffer = Array.isArray(data)
    ? Buffer.concat(data)
    : Buffer.isBuffer(data)
      ? data
      : Buffer.from(data as ArrayBuffer);

  if (buffer.byteLength === 0) {
    throw new Error("Empty WebSocket message");
  }

  return {
    type: buffer[0] as MessageType,
    payload: new Uint8Array(buffer.subarray(1))
  };
}

export function sendBinary(ws: WebSocket, type: MessageType, payload: Uint8Array): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(encodeMessage(type, payload), { binary: true });
  }
}

export function sendJson(ws: WebSocket, type: MessageType, value: unknown): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(encodeJsonMessage(type, value), { binary: true });
  }
}
