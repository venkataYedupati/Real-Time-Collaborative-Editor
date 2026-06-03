# Real-Time Collaborative Editor

A Google Docs-like collaborative text editor using Yjs CRDTs, a Node.js TypeScript WebSocket server, Redis pub/sub plus stream replay, PostgreSQL snapshots, JWT auth, and a React 18 + Tiptap frontend.

## Stack

- Backend: Node.js 20, TypeScript, `ws`
- CRDT: Yjs
- Frontend: React 18, TypeScript, Tiptap collaboration extensions
- Database: PostgreSQL 16
- Cache/pub-sub: Redis 7
- Auth: JWT access tokens and rotating refresh tokens
- Containers: Docker Compose
- Testing: Jest and Playwright

## Quick Start

```bash
cd collab-editor/docker
docker compose up --build
```

Open the app at `http://localhost:5173`.

For local development without Docker:

```bash
cd collab-editor
npm install
cp server/.env.example server/.env
npm run dev
```

The local path still needs PostgreSQL and Redis running with the `DATABASE_URL` and `REDIS_URL` from `server/.env`.

## Architecture

```mermaid
flowchart LR
  A["React + Tiptap client<br/>Y.Doc local replica"] <--> B["Node.js WebSocket server<br/>document room"]
  B <--> C["Redis pub/sub<br/>cross-instance relay"]
  C <--> D["Node.js WebSocket server<br/>replica"]
  B --> E["PostgreSQL<br/>snapshots + versions"]
  D --> E
  C --> F["Redis Streams<br/>pending update replay"]
```

Each browser keeps a local Yjs document. Edits are encoded as compact binary `Uint8Array` updates and sent over WebSocket. The server applies the update to the room's `Y.Doc`, broadcasts it to other clients in the room, publishes it to Redis for other server instances, appends it to Redis Streams for hot replay, and writes it to PostgreSQL for durable recovery.

## Yjs CRDT Model

The shared document is a `Y.Doc` with these shared types:

- `Y.XmlFragment("content")` stores the Tiptap/ProseMirror rich-text tree.
- `Y.Text("plainText")` is initialized for plain-text export or fallback workflows.
- `Y.Map("metadata")` stores document metadata such as title and creator.

Yjs updates are commutative, associative, and idempotent. If two users type at the same time, both clients generate operations with unique client clocks. Applying the updates in either order produces the same final document.

## Why There Is No Central Lock

The server is not the source of editing truth. It is a relay, persistence point, and permission boundary. Clients can apply their own edits immediately, then merge remote edits when they arrive. Because Yjs updates are deterministic and idempotent, the system does not need document locks, edit ownership windows, or manual conflict resolution.

## CRDTs vs Operational Transforms

| Area | CRDTs with Yjs | Operational Transforms |
| --- | --- | --- |
| Offline edits | Natural fit; local edits merge later | Requires server-side transform history and careful replay |
| Server role | Relay and persistence layer | Usually central sequencing authority |
| Conflict handling | Encoded in data type semantics | Encoded in transform functions |
| Horizontal scaling | Easier with pub/sub because updates are idempotent | Harder because ordering and transform context matter |
| Implementation risk | Lower with mature Yjs primitives | High for rich text unless using a proven OT engine |

CRDTs win for this project because the editor needs offline mode, reconnection, horizontal WebSocket replicas, and zero merge conflicts without sticky sessions.

## Implemented Features

- Room-based WebSocket collaboration with one room per document.
- Binary Yjs state sync on connect and binary Yjs update broadcast on edit.
- Awareness protocol relay for collaborator cursors and presence.
- PostgreSQL users, refresh tokens, documents, permissions, snapshots, updates, and named versions.
- Snapshot persistence every 30 seconds.
- Restart recovery from PostgreSQL pending updates plus Redis Stream entries after the last snapshot stream id.
- Redis pub/sub relay between server instances.
- JWT auth with owner/editor/viewer permissions.
- React document list with create, rename, delete, sharing, and version saves.
- Tiptap toolbar for headings, bold, italic, underline, bullet lists, and code blocks.
- Read-only viewer mode.
- Offline local update queue flushed on reconnect.
- Auto-save indicator driven by snapshot acknowledgements.

## API and WebSocket Protocol

WebSocket URL:

```text
ws://localhost:4000/ws/documents/:documentId?token=:accessToken
```

Binary message format:

```text
[1 byte message type][Yjs or JSON payload]
```

Message types:

| Type | Name | Direction |
| --- | --- | --- |
| `0` | Sync state | Server to client |
| `1` | Yjs update | Client/server both ways |
| `2` | Awareness update | Client/server both ways |
| `3` | Saved metadata | Server to client |
| `4` | Error metadata | Server to client |

## Load Test Results

The k6 WebSocket load script is in `tests/load/ws-collab.js`.

```bash
cd collab-editor
k6 run tests/load/ws-collab.js
```

Current local result for this workspace: not executed because `k6` is not installed. The acceptance targets are:

| Metric | Target |
| --- | --- |
| Collaborators on one document | 500+ |
| LAN sync latency | < 100 ms |
| WAN sync latency | < 300 ms |
| WebSocket capacity | 10K+ concurrent connections per tuned deployment |
| Reconnect and resync | < 2 seconds |

## Tests

```bash
npm run test
npm run build
```

Server Jest tests cover binary protocol round-tripping and Yjs conflict-free merge behavior. Client Playwright smoke tests verify the React entry screen.

## Notes

The load target of 10K+ concurrent connections requires production tuning: multiple Node processes, Redis-backed fan-out, OS file descriptor limits, WebSocket ping intervals, database pool sizing, and a load balancer configured for WebSocket upgrades.
