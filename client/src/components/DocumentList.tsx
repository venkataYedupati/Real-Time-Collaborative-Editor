import { Check, FileText, Pencil, Plus, Trash2, X } from "lucide-react";
import { useState } from "react";
import type { DocumentSummary } from "../lib/api";

type DocumentListProps = {
  documents: DocumentSummary[];
  selectedDocumentId: string | null;
  onSelect: (documentId: string) => void;
  onCreate: (title: string) => Promise<void>;
  onRename: (documentId: string, title: string) => Promise<void>;
  onDelete: (documentId: string) => Promise<void>;
};

export function DocumentList({
  documents,
  selectedDocumentId,
  onSelect,
  onCreate,
  onRename,
  onDelete
}: DocumentListProps) {
  const [newTitle, setNewTitle] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");

  const create = async () => {
    await onCreate(newTitle.trim() || "Untitled document");
    setNewTitle("");
  };

  const startRename = (document: DocumentSummary) => {
    setEditingId(document.id);
    setEditingTitle(document.title);
  };

  const submitRename = async (documentId: string) => {
    const title = editingTitle.trim();
    if (title) {
      await onRename(documentId, title);
    }
    setEditingId(null);
    setEditingTitle("");
  };

  return (
    <aside className="document-list">
      <div className="sidebar-header">
        <div>
          <h1>Collaborative Editor</h1>
          <p>Yjs shared documents</p>
        </div>
      </div>

      <div className="create-row">
        <input
          value={newTitle}
          placeholder="New document title"
          onChange={(event) => setNewTitle(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              void create();
            }
          }}
        />
        <button type="button" className="icon-button primary" title="Create document" onClick={() => void create()}>
          <Plus size={18} />
        </button>
      </div>

      <div className="documents">
        {documents.map((document) => {
          const selected = document.id === selectedDocumentId;
          const editing = document.id === editingId;

          return (
            <div key={document.id} className={`document-row ${selected ? "selected" : ""}`}>
              <button
                type="button"
                className="document-main"
                onClick={() => onSelect(document.id)}
              >
                <FileText size={18} />
                <span>
                  {editing ? (
                    <input
                      className="rename-input"
                      value={editingTitle}
                      autoFocus
                      onChange={(event) => setEditingTitle(event.target.value)}
                      onClick={(event) => event.stopPropagation()}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          void submitRename(document.id);
                        }
                        if (event.key === "Escape") {
                          setEditingId(null);
                        }
                      }}
                    />
                  ) : (
                    <strong>{document.title}</strong>
                  )}
                  <small>{document.role} · {document.ownerName}</small>
                </span>
              </button>
              <div className="row-actions">
                {editing ? (
                  <>
                    <button type="button" className="icon-button" title="Save title" onClick={() => void submitRename(document.id)}>
                      <Check size={15} />
                    </button>
                    <button type="button" className="icon-button" title="Cancel rename" onClick={() => setEditingId(null)}>
                      <X size={15} />
                    </button>
                  </>
                ) : (
                  <>
                    {document.role !== "viewer" && (
                      <button type="button" className="icon-button" title="Rename document" onClick={() => startRename(document)}>
                        <Pencil size={15} />
                      </button>
                    )}
                    {document.role === "owner" && (
                      <button type="button" className="icon-button danger" title="Delete document" onClick={() => void onDelete(document.id)}>
                        <Trash2 size={15} />
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </aside>
  );
}
