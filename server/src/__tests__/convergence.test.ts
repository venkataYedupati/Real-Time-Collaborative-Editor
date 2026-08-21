/**
 * CRDT convergence tests for the Yjs collaborative document model.
 *
 * These tests prove Yjs's fundamental safety property: no matter how many
 * clients edit a document concurrently while offline, applying all updates in
 * any order on any replica produces the same final state (Strong Eventual
 * Consistency). A failure here means collaborative editing is broken at the
 * data-structure level — not just a UI bug.
 *
 * Each test simulates real network conditions:
 *   - Clients fork from a common base state (what they had when they went offline)
 *   - Each client makes independent edits while disconnected
 *   - All updates are exchanged (in arbitrary order) and applied to every replica
 *   - Every replica must have identical state
 */

import * as Y from "yjs";

// ── helpers ──────────────────────────────────────────────────────────────────

/** Fork a new doc from an existing one, capturing current state as a baseline. */
function fork(source: Y.Doc): Y.Doc {
  const replica = new Y.Doc();
  Y.applyUpdate(replica, Y.encodeStateAsUpdate(source));
  return replica;
}

/**
 * Exchange all pending updates between an arbitrary number of replicas.
 * Each replica sends the diff since the other replicas last synced
 * (approximated here as the full state, which is safe for testing).
 */
function syncAll(...replicas: Y.Doc[]): void {
  // Collect the full state of each replica BEFORE any sync so we exchange
  // each client's independent work, not the already-merged state.
  const updates = replicas.map((r) => Y.encodeStateAsUpdate(r));
  for (const replica of replicas) {
    for (const update of updates) {
      Y.applyUpdate(replica, update);
    }
  }
}

function text(doc: Y.Doc): string {
  return doc.getText("plainText").toString();
}

function meta(doc: Y.Doc, key: string): unknown {
  return doc.getMap("metadata").get(key);
}

// ── tests ─────────────────────────────────────────────────────────────────────

describe("CRDT convergence — concurrent inserts", () => {
  it("two clients inserting at the same position converge to the same length", () => {
    const base = new Y.Doc();
    const alice = fork(base);
    const bob = fork(base);

    alice.getText("plainText").insert(0, "A");
    bob.getText("plainText").insert(0, "B");

    syncAll(alice, bob);

    expect(text(alice)).toHaveLength(2);
    expect(text(alice)).toBe(text(bob));
    expect(text(alice)).toContain("A");
    expect(text(alice)).toContain("B");
  });

  it("three clients inserting at different positions all converge", () => {
    const base = new Y.Doc();
    base.getText("plainText").insert(0, "---");

    const alice = fork(base);
    const bob = fork(base);
    const charlie = fork(base);

    alice.getText("plainText").insert(0, "A");  // prepend
    bob.getText("plainText").insert(1, "B");    // middle
    charlie.getText("plainText").insert(3, "C"); // append

    syncAll(alice, bob, charlie);

    expect(text(alice)).toBe(text(bob));
    expect(text(bob)).toBe(text(charlie));
    expect(text(alice)).toContain("A");
    expect(text(alice)).toContain("B");
    expect(text(alice)).toContain("C");
    // The three original dashes are still present but Yjs may interleave
    // concurrent inserts between them — check count, not contiguity.
    const dashes = text(alice).split("").filter((c) => c === "-").length;
    expect(dashes).toBe(3);
    expect(text(alice)).toHaveLength(6); // "---" + A + B + C
  });
});

describe("CRDT convergence — multi-round offline sync", () => {
  it("converges after two rounds of divergent offline edits", () => {
    // Round 1: both clients start from empty, edit offline, then sync.
    const base = new Y.Doc();
    let alice = fork(base);
    let bob = fork(base);

    alice.getText("plainText").insert(0, "hello ");
    bob.getText("plainText").insert(0, "world");

    syncAll(alice, bob);
    const afterRound1 = text(alice);
    expect(afterRound1).toBe(text(bob));
    expect(afterRound1).toContain("hello ");
    expect(afterRound1).toContain("world");

    // Round 2: both clients fork again from the merged state and make new edits.
    alice = fork(alice);
    bob = fork(bob);

    alice.getText("plainText").insert(0, "[ALICE] ");
    bob.getText("plainText").insert(text(bob).length, " [BOB]");

    syncAll(alice, bob);

    expect(text(alice)).toBe(text(bob));
    expect(text(alice)).toContain("[ALICE]");
    expect(text(alice)).toContain("[BOB]");
    expect(text(alice)).toContain("hello ");
    expect(text(alice)).toContain("world");
  });

  it("update order does not affect the final merged state", () => {
    const base = new Y.Doc();
    const alice = fork(base);
    const bob = fork(base);

    alice.getText("plainText").insert(0, "A");
    bob.getText("plainText").insert(0, "B");

    const aliceUpdate = Y.encodeStateAsUpdate(alice, Y.encodeStateVector(base));
    const bobUpdate = Y.encodeStateAsUpdate(bob, Y.encodeStateVector(base));

    // Apply in A-then-B order.
    const mergedAB = new Y.Doc();
    Y.applyUpdate(mergedAB, Y.encodeStateAsUpdate(base));
    Y.applyUpdate(mergedAB, aliceUpdate);
    Y.applyUpdate(mergedAB, bobUpdate);

    // Apply in B-then-A order.
    const mergedBA = new Y.Doc();
    Y.applyUpdate(mergedBA, Y.encodeStateAsUpdate(base));
    Y.applyUpdate(mergedBA, bobUpdate);
    Y.applyUpdate(mergedBA, aliceUpdate);

    expect(text(mergedAB)).toBe(text(mergedBA));
  });
});

describe("CRDT convergence — concurrent deletes and inserts", () => {
  it("delete on one client and insert on another converge without data loss", () => {
    const base = new Y.Doc();
    base.getText("plainText").insert(0, "hello world");

    const alice = fork(base);
    const bob = fork(base);

    // Alice deletes "world" (chars 6–10).
    alice.getText("plainText").delete(6, 5);

    // Bob inserts at the start while Alice is offline.
    bob.getText("plainText").insert(0, "say: ");

    syncAll(alice, bob);

    // Both must agree on the same final text.
    expect(text(alice)).toBe(text(bob));
    // Bob's insert must survive regardless of Alice's delete.
    expect(text(alice)).toContain("say: ");
    // Alice's delete of "world" must survive regardless of Bob's insert.
    expect(text(alice)).not.toContain("world");
  });

  it("both clients deleting the same range is idempotent", () => {
    const base = new Y.Doc();
    base.getText("plainText").insert(0, "abcdef");

    const alice = fork(base);
    const bob = fork(base);

    // Both clients delete the same 3 characters while offline.
    alice.getText("plainText").delete(0, 3);
    bob.getText("plainText").delete(0, 3);

    syncAll(alice, bob);

    // The deletion should only be applied once — result is "def", not "".
    expect(text(alice)).toBe("def");
    expect(text(bob)).toBe("def");
  });
});

describe("CRDT convergence — concurrent edits across multiple shared types", () => {
  it("concurrent metadata and text edits both survive sync", () => {
    const base = new Y.Doc();
    base.getMap("metadata").set("title", "Draft");
    base.getText("plainText").insert(0, "initial content");

    const alice = fork(base);
    const bob = fork(base);

    // Alice updates the document title in metadata.
    alice.getMap("metadata").set("title", "Final");
    alice.getMap("metadata").set("lastEditedBy", "alice");

    // Bob edits the text body.
    bob.getText("plainText").insert(0, "EDITED: ");
    bob.getText("plainText").delete(
      "EDITED: ".length + "initial content".length,
      0
    );

    syncAll(alice, bob);

    // Metadata changes from Alice survive on Bob's replica.
    expect(meta(bob, "title")).toBe("Final");
    expect(meta(bob, "lastEditedBy")).toBe("alice");
    // Text changes from Bob survive on Alice's replica.
    expect(text(alice)).toContain("EDITED:");
    // Both replicas agree.
    expect(text(alice)).toBe(text(bob));
    expect(meta(alice, "title")).toBe(meta(bob, "title"));
  });

  it("concurrent conflicting metadata updates resolve deterministically", () => {
    const base = new Y.Doc();
    base.getMap("metadata").set("title", "Original");

    const alice = fork(base);
    const bob = fork(base);

    // Both change the title to different values while offline.
    alice.getMap("metadata").set("title", "Alice's Title");
    bob.getMap("metadata").set("title", "Bob's Title");

    syncAll(alice, bob);

    // Yjs last-write-wins for map values — both replicas must agree on the
    // same value even though they don't agree on WHICH value wins.
    expect(meta(alice, "title")).toBe(meta(bob, "title"));
  });
});

describe("CRDT convergence — stress: many concurrent clients", () => {
  it("10 clients each appending a unique character all converge", () => {
    const base = new Y.Doc();
    const chars = "ABCDEFGHIJ";
    const clients = chars.split("").map(() => fork(base));

    clients.forEach((client, i) => {
      client.getText("plainText").insert(i, chars[i]);
    });

    syncAll(...clients);

    const finalText = text(clients[0]);
    // All clients must agree.
    for (const client of clients) {
      expect(text(client)).toBe(finalText);
    }
    // All characters must be present exactly once.
    for (const char of chars) {
      expect(finalText.split(char).length - 1).toBe(1);
    }
    expect(finalText).toHaveLength(10);
  });
});
