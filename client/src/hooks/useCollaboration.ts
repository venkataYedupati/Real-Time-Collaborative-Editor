import { useEffect, useMemo, useRef, useState } from "react";
import * as Y from "yjs";
import {
  applyAwarenessUpdate,
  encodeAwarenessUpdate
} from "y-protocols/awareness";
import type { AuthUser, DocumentRole } from "../lib/api";
import { wsUrl } from "../lib/api";
import {
  base64ToUint8,
  createAwareness,
  createYDoc,
  decodeJson,
  decodeMessage,
  encodeMessage,
  MessageType,
  stableUserColor,
  uint8ToBase64,
  type CollaborationUser
} from "../lib/yjs";

type ConnectionStatus = "connecting" | "online" | "offline";

type SavedPayload = {
  savedAt: string;
  role?: DocumentRole;
};

type ErrorPayload = {
  message: string;
};

type UseCollaborationResult = {
  ydoc: Y.Doc;
  provider: { awareness: ReturnType<typeof createAwareness> };
  status: ConnectionStatus;
  collaborators: CollaborationUser[];
  localUser: CollaborationUser;
  lastSavedAt: string | null;
  pendingUpdates: number;
  error: string | null;
};

function queueKey(documentId: string): string {
  return `collab-editor:pending-updates:${documentId}`;
}

function readQueue(documentId: string): string[] {
  const raw = window.localStorage.getItem(queueKey(documentId));
  if (!raw) {
    return [];
  }

  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeQueue(documentId: string, updates: string[]): void {
  if (updates.length === 0) {
    window.localStorage.removeItem(queueKey(documentId));
    return;
  }
  window.localStorage.setItem(queueKey(documentId), JSON.stringify(updates.slice(-500)));
}

function collaboratorsFromAwareness(
  awareness: ReturnType<typeof createAwareness>,
  localClientId: number
): CollaborationUser[] {
  return Array.from(awareness.getStates().entries())
    .filter(([clientId]) => clientId !== localClientId)
    .map(([, state]) => state.user as CollaborationUser | undefined)
    .filter((user): user is CollaborationUser => Boolean(user?.id && user?.name));
}

export function useCollaboration(
  documentId: string,
  token: string,
  user: AuthUser,
  role: DocumentRole
): UseCollaborationResult {
  const localUser = useMemo<CollaborationUser>(
    () => ({
      ...user,
      color: stableUserColor(user.id)
    }),
    [user]
  );

  const ydoc = useMemo(() => createYDoc(), [documentId]);
  const awareness = useMemo(() => createAwareness(ydoc, localUser), [ydoc]);
  const provider = useMemo(() => ({ awareness }), [awareness]);
  const socketRef = useRef<WebSocket | null>(null);
  const reconnectTimer = useRef<number | null>(null);
  const manualClose = useRef(false);
  const [status, setStatus] = useState<ConnectionStatus>("connecting");
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);
  const [pendingUpdates, setPendingUpdates] = useState(() => readQueue(documentId).length);
  const [collaborators, setCollaborators] = useState<CollaborationUser[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    awareness.setLocalStateField("user", localUser);
  }, [awareness, localUser]);

  useEffect(() => {
    const updateCollaborators = () => {
      setCollaborators(collaboratorsFromAwareness(awareness, ydoc.clientID));
    };

    awareness.on("update", updateCollaborators);
    updateCollaborators();

    return () => {
      awareness.off("update", updateCollaborators);
    };
  }, [awareness, ydoc]);

  useEffect(() => {
    manualClose.current = false;
    setStatus("connecting");
    setError(null);

    const flushQueue = (socket: WebSocket) => {
      const queued = readQueue(documentId);
      for (const encoded of queued) {
        socket.send(encodeMessage(MessageType.Update, base64ToUint8(encoded)));
      }
      writeQueue(documentId, []);
      setPendingUpdates(0);
    };

    const queueUpdate = (update: Uint8Array) => {
      const queued = readQueue(documentId);
      queued.push(uint8ToBase64(update));
      writeQueue(documentId, queued);
      setPendingUpdates(queued.length);
    };

    const sendAwareness = () => {
      const socket = socketRef.current;
      if (!socket || socket.readyState !== WebSocket.OPEN) {
        return;
      }
      const update = encodeAwarenessUpdate(awareness, [ydoc.clientID]);
      socket.send(encodeMessage(MessageType.Awareness, update));
    };

    const ydocUpdateHandler = (update: Uint8Array, origin: unknown) => {
      if (origin === "remote") {
        return;
      }

      if (role === "viewer") {
        return;
      }

      const socket = socketRef.current;
      if (socket?.readyState === WebSocket.OPEN) {
        socket.send(encodeMessage(MessageType.Update, update));
      } else {
        queueUpdate(update);
      }
    };

    const awarenessUpdateHandler = (
      change: { added: number[]; updated: number[]; removed: number[] },
      origin: unknown
    ) => {
      if (origin === "remote") {
        return;
      }

      const socket = socketRef.current;
      if (!socket || socket.readyState !== WebSocket.OPEN) {
        return;
      }

      const changedClients = [...change.added, ...change.updated, ...change.removed];
      if (changedClients.length > 0) {
        socket.send(
          encodeMessage(
            MessageType.Awareness,
            encodeAwarenessUpdate(awareness, changedClients)
          )
        );
      }
    };

    const connect = () => {
      const socket = new WebSocket(wsUrl(documentId, token));
      socket.binaryType = "arraybuffer";
      socketRef.current = socket;

      socket.onopen = () => {
        setStatus("online");
        setError(null);
        sendAwareness();
        flushQueue(socket);
      };

      socket.onmessage = (event) => {
        if (!(event.data instanceof ArrayBuffer)) {
          return;
        }

        const message = decodeMessage(event.data);
        if (message.type === MessageType.SyncState || message.type === MessageType.Update) {
          Y.applyUpdate(ydoc, message.payload, "remote");
          return;
        }

        if (message.type === MessageType.Awareness) {
          applyAwarenessUpdate(awareness, message.payload, "remote");
          return;
        }

        if (message.type === MessageType.Saved) {
          const payload = decodeJson<SavedPayload>(message.payload);
          setLastSavedAt(payload.savedAt);
          return;
        }

        if (message.type === MessageType.Error) {
          const payload = decodeJson<ErrorPayload>(message.payload);
          setError(payload.message);
        }
      };

      socket.onclose = () => {
        if (socketRef.current === socket) {
          socketRef.current = null;
        }

        if (manualClose.current) {
          return;
        }

        setStatus("offline");
        reconnectTimer.current = window.setTimeout(connect, 1200);
      };

      socket.onerror = () => {
        setStatus("offline");
      };
    };

    ydoc.on("update", ydocUpdateHandler);
    awareness.on("update", awarenessUpdateHandler);
    connect();

    return () => {
      manualClose.current = true;
      ydoc.off("update", ydocUpdateHandler);
      awareness.off("update", awarenessUpdateHandler);
      if (reconnectTimer.current) {
        window.clearTimeout(reconnectTimer.current);
      }
      socketRef.current?.close();
      socketRef.current = null;
      awareness.setLocalState(null);
    };
  }, [awareness, documentId, role, token, ydoc]);

  return {
    ydoc,
    provider,
    status,
    collaborators,
    localUser,
    lastSavedAt,
    pendingUpdates,
    error
  };
}
