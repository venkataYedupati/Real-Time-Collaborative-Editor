import * as Y from "yjs";
import { decodeMessage, encodeMessage, MessageType } from "../ws/protocol.js";

describe("WebSocket binary protocol", () => {
  it("round-trips Yjs binary updates with a one-byte message type", () => {
    const doc = new Y.Doc();
    doc.getText("plainText").insert(0, "hello");
    const update = Y.encodeStateAsUpdate(doc);

    const encoded = encodeMessage(MessageType.Update, update);
    const decoded = decodeMessage(encoded);

    expect(decoded.type).toBe(MessageType.Update);
    expect(decoded.payload).toEqual(update);
  });

  it("merges concurrent Yjs updates without conflicts", () => {
    const base = new Y.Doc();
    const stateVector = Y.encodeStateVector(base);

    const left = new Y.Doc();
    Y.applyUpdate(left, Y.encodeStateAsUpdate(base));
    left.getText("plainText").insert(0, "A");

    const right = new Y.Doc();
    Y.applyUpdate(right, Y.encodeStateAsUpdate(base));
    right.getText("plainText").insert(0, "B");

    const leftUpdate = Y.encodeStateAsUpdate(left, stateVector);
    const rightUpdate = Y.encodeStateAsUpdate(right, stateVector);

    const merged = new Y.Doc();
    Y.applyUpdate(merged, leftUpdate);
    Y.applyUpdate(merged, rightUpdate);

    expect(merged.getText("plainText").toString()).toHaveLength(2);
    expect(merged.getText("plainText").toString()).toEqual(expect.stringContaining("A"));
    expect(merged.getText("plainText").toString()).toEqual(expect.stringContaining("B"));
  });
});
