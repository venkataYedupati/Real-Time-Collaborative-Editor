import * as Y from "yjs";
import { Awareness } from "y-protocols/awareness";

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

export type CollaborationUser = {
  id: string;
  name: string;
  email: string;
  color: string;
};

export function createYDoc(): Y.Doc {
  const doc = new Y.Doc();
  doc.getMap("metadata");
  doc.getText("plainText");
  doc.getXmlFragment("content");
  return doc;
}

export function createAwareness(doc: Y.Doc, user: CollaborationUser): Awareness {
  const awareness = new Awareness(doc);
  awareness.setLocalStateField("user", user);
  return awareness;
}

export function encodeMessage(type: MessageType, payload: Uint8Array): Uint8Array {
  const message = new Uint8Array(payload.byteLength + 1);
  message[0] = type;
  message.set(payload, 1);
  return message;
}

export function decodeMessage(data: ArrayBuffer): DecodedMessage {
  const buffer = new Uint8Array(data);
  if (buffer.byteLength === 0) {
    throw new Error("Empty message");
  }
  return {
    type: buffer[0] as MessageType,
    payload: buffer.slice(1)
  };
}

export function encodeJson(type: MessageType, value: unknown): Uint8Array {
  return encodeMessage(type, new TextEncoder().encode(JSON.stringify(value)));
}

export function decodeJson<T>(payload: Uint8Array): T {
  return JSON.parse(new TextDecoder().decode(payload)) as T;
}

export function uint8ToBase64(update: Uint8Array): string {
  let binary = "";
  for (const byte of update) {
    binary += String.fromCharCode(byte);
  }
  return window.btoa(binary);
}

export function base64ToUint8(value: string): Uint8Array {
  const binary = window.atob(value);
  const update = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    update[index] = binary.charCodeAt(index);
  }
  return update;
}

const palette = [
  "#2563eb",
  "#dc2626",
  "#16a34a",
  "#9333ea",
  "#ca8a04",
  "#0891b2",
  "#be123c",
  "#4f46e5"
];

export function stableUserColor(userId: string): string {
  let hash = 0;
  for (const char of userId) {
    hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  }
  return palette[hash % palette.length];
}
