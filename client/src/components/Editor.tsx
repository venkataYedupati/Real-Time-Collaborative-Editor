import { useEffect, useMemo, useState } from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Underline from "@tiptap/extension-underline";
import Placeholder from "@tiptap/extension-placeholder";
import Collaboration from "@tiptap/extension-collaboration";
import CollaborationCursor from "@tiptap/extension-collaboration-cursor";
import { Clock3, Eye, Save, Share2, Wifi, WifiOff } from "lucide-react";
import type { AuthUser, DocumentSummary, VersionSummary } from "../lib/api";
import { listVersions, saveVersion, shareDocument } from "../lib/api";
import { useCollaboration } from "../hooks/useCollaboration";
import { Toolbar } from "./Toolbar";
import { Presence } from "./Presence";

type EditorProps = {
  document: DocumentSummary;
  token: string;
  user: AuthUser;
  onDocumentChanged: () => Promise<void>;
};

function formatSavedAt(value: string | null): string {
  if (!value) {
    return "Not saved yet";
  }
  return `Saved ${new Date(value).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
}

export function Editor({ document, token, user, onDocumentChanged }: EditorProps) {
  const {
    ydoc,
    provider,
    status,
    collaborators,
    localUser,
    lastSavedAt,
    pendingUpdates,
    error
  } = useCollaboration(document.id, token, user, document.role);
  const readOnly = document.role === "viewer";
  const [shareOpen, setShareOpen] = useState(false);
  const [shareEmail, setShareEmail] = useState("");
  const [shareRole, setShareRole] = useState<"editor" | "viewer">("editor");
  const [shareMessage, setShareMessage] = useState<string | null>(null);
  const [versionName, setVersionName] = useState("");
  const [versions, setVersions] = useState<VersionSummary[]>([]);

  const extensions = useMemo(
    () => [
      StarterKit.configure({
        history: false
      }),
      Underline,
      Placeholder.configure({
        placeholder: readOnly ? "This shared document is empty." : "Start writing together..."
      }),
      Collaboration.configure({
        document: ydoc,
        field: "content"
      }),
      CollaborationCursor.configure({
        provider,
        user: {
          name: localUser.name,
          color: localUser.color
        }
      })
    ],
    [localUser.color, localUser.name, provider, readOnly, ydoc]
  );

  const editor = useEditor(
    {
      extensions,
      editable: !readOnly,
      editorProps: {
        attributes: {
          class: "editor-surface"
        }
      }
    },
    [document.id, extensions]
  );

  useEffect(() => {
    editor?.setEditable(!readOnly);
  }, [editor, readOnly]);

  useEffect(() => {
    void listVersions(token, document.id)
      .then((result) => setVersions(result.versions))
      .catch(() => setVersions([]));
  }, [document.id, token]);

  const submitShare = async () => {
    setShareMessage(null);
    try {
      await shareDocument(token, document.id, shareEmail, shareRole);
      setShareMessage("Access updated");
      setShareEmail("");
    } catch (shareError) {
      setShareMessage(shareError instanceof Error ? shareError.message : "Share failed");
    }
  };

  const submitVersion = async () => {
    const name = versionName.trim() || `Version ${new Date().toLocaleString()}`;
    const result = await saveVersion(token, document.id, name);
    setVersions((current) => [result.version, ...current]);
    setVersionName("");
    await onDocumentChanged();
  };

  return (
    <main className="editor-layout">
      <header className="editor-header">
        <div className="title-group">
          <h2>{document.title}</h2>
          <div className="status-line">
            <span className={`connection-status ${status}`}>
              {status === "online" ? <Wifi size={15} /> : <WifiOff size={15} />}
              {status}
            </span>
            <span>
              <Clock3 size={15} />
              {formatSavedAt(lastSavedAt)}
            </span>
            {pendingUpdates > 0 && <span>{pendingUpdates} queued offline</span>}
            {readOnly && (
              <span>
                <Eye size={15} />
                Read-only
              </span>
            )}
          </div>
        </div>
        <Presence collaborators={collaborators} localUser={localUser} />
        <button
          className="button secondary"
          type="button"
          disabled={document.role !== "owner"}
          onClick={() => setShareOpen((open) => !open)}
        >
          <Share2 size={17} />
          Share
        </button>
      </header>

      {shareOpen && (
        <section className="share-panel">
          <input
            value={shareEmail}
            placeholder="teammate@example.com"
            onChange={(event) => setShareEmail(event.target.value)}
          />
          <select value={shareRole} onChange={(event) => setShareRole(event.target.value as "editor" | "viewer")}>
            <option value="editor">Editor</option>
            <option value="viewer">Viewer</option>
          </select>
          <button className="button primary" type="button" onClick={() => void submitShare()}>
            Invite
          </button>
          {shareMessage && <span className="inline-message">{shareMessage}</span>}
        </section>
      )}

      <Toolbar editor={editor} disabled={readOnly} />

      {error && <div className="error-banner">{error}</div>}

      <section className="document-workspace">
        <EditorContent editor={editor} />
      </section>

      <footer className="version-bar">
        <div className="version-form">
          <input
            value={versionName}
            placeholder="Name this version"
            disabled={readOnly}
            onChange={(event) => setVersionName(event.target.value)}
          />
          <button className="button secondary" type="button" disabled={readOnly} onClick={() => void submitVersion()}>
            <Save size={16} />
            Save version
          </button>
        </div>
        <div className="versions">
          {versions.slice(0, 4).map((version) => (
            <span key={version.id} title={new Date(version.createdAt).toLocaleString()}>
              {version.name}
            </span>
          ))}
        </div>
      </footer>
    </main>
  );
}
