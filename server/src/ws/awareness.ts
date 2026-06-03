import {
  applyAwarenessUpdate,
  Awareness,
  encodeAwarenessUpdate,
  removeAwarenessStates
} from "y-protocols/awareness";

export type AwarenessOrigin =
  | { source: "local"; connectionId: string }
  | { source: "redis" }
  | { source: "disconnect"; connectionId: string };

export function applyRemoteAwareness(
  awareness: Awareness,
  update: Uint8Array,
  origin: AwarenessOrigin
): void {
  applyAwarenessUpdate(awareness, update, origin);
}

export function encodeChangedAwareness(awareness: Awareness, clientIds: number[]): Uint8Array {
  return encodeAwarenessUpdate(awareness, clientIds);
}

export function removeConnectionAwareness(
  awareness: Awareness,
  clientIds: number[],
  connectionId: string
): void {
  if (clientIds.length > 0) {
    removeAwarenessStates(awareness, clientIds, { source: "disconnect", connectionId });
  }
}
