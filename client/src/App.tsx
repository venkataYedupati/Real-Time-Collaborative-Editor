import type { FormEvent } from "react";
import { useEffect, useMemo, useState } from "react";
import { LogOut } from "lucide-react";
import {
  createDocument,
  deleteDocument,
  listDocuments,
  login,
  refresh,
  register,
  renameDocument,
  type AuthResponse,
  type DocumentSummary
} from "./lib/api";
import { DocumentList } from "./components/DocumentList";
import { Editor } from "./components/Editor";

const authKey = "collab-editor:auth";

type AuthState = AuthResponse;

function readAuth(): AuthState | null {
  const raw = window.localStorage.getItem(authKey);
  if (!raw) {
    return null;
  }
  try {
    return JSON.parse(raw) as AuthState;
  } catch {
    window.localStorage.removeItem(authKey);
    return null;
  }
}

function writeAuth(auth: AuthState | null): void {
  if (!auth) {
    window.localStorage.removeItem(authKey);
    return;
  }
  window.localStorage.setItem(authKey, JSON.stringify(auth));
}

function AuthScreen({ onAuth }: { onAuth: (auth: AuthState) => void }) {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [email, setEmail] = useState("demo@example.com");
  const [name, setName] = useState("Demo User");
  const [password, setPassword] = useState("password123");
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    try {
      const auth = mode === "login"
        ? await login(email, password)
        : await register(email, name, password);
      writeAuth(auth);
      onAuth(auth);
    } catch (authError) {
      setError(authError instanceof Error ? authError.message : "Authentication failed");
    }
  };

  return (
    <div className="auth-shell">
      <form className="auth-panel" onSubmit={(event) => void submit(event)}>
        <div>
          <h1>Collaborative Editor</h1>
          <p>Sign in to create and edit shared Yjs documents.</p>
        </div>
        <div className="segmented-control">
          <button type="button" className={mode === "login" ? "selected" : ""} onClick={() => setMode("login")}>
            Login
          </button>
          <button type="button" className={mode === "register" ? "selected" : ""} onClick={() => setMode("register")}>
            Register
          </button>
        </div>
        {mode === "register" && (
          <label>
            Name
            <input value={name} onChange={(event) => setName(event.target.value)} />
          </label>
        )}
        <label>
          Email
          <input type="email" value={email} onChange={(event) => setEmail(event.target.value)} />
        </label>
        <label>
          Password
          <input type="password" value={password} onChange={(event) => setPassword(event.target.value)} />
        </label>
        {error && <div className="error-banner">{error}</div>}
        <button className="button primary" type="submit">
          {mode === "login" ? "Login" : "Register"}
        </button>
      </form>
    </div>
  );
}

export default function App() {
  const [auth, setAuth] = useState<AuthState | null>(() => readAuth());
  const [documents, setDocuments] = useState<DocumentSummary[]>([]);
  const [selectedDocumentId, setSelectedDocumentId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const selectedDocument = useMemo(
    () => documents.find((document) => document.id === selectedDocumentId) ?? documents[0] ?? null,
    [documents, selectedDocumentId]
  );

  const loadDocs = async (token = auth?.accessToken) => {
    if (!token) {
      return;
    }
    const result = await listDocuments(token);
    setDocuments(result.documents);
    if (!selectedDocumentId && result.documents[0]) {
      setSelectedDocumentId(result.documents[0].id);
    }
  };

  useEffect(() => {
    if (!auth) {
      return;
    }

    void loadDocs().catch(async (loadError) => {
      if (!auth.refreshToken) {
        setError(loadError instanceof Error ? loadError.message : "Failed to load documents");
        return;
      }

      try {
        const nextAuth = await refresh(auth.refreshToken);
        writeAuth(nextAuth);
        setAuth(nextAuth);
        await loadDocs(nextAuth.accessToken);
      } catch {
        writeAuth(null);
        setAuth(null);
      }
    });
  }, [auth?.accessToken]);

  if (!auth) {
    return <AuthScreen onAuth={setAuth} />;
  }

  const create = async (title: string) => {
    const result = await createDocument(auth.accessToken, title);
    setDocuments((current) => [result.document, ...current]);
    setSelectedDocumentId(result.document.id);
  };

  const rename = async (documentId: string, title: string) => {
    await renameDocument(auth.accessToken, documentId, title);
    setDocuments((current) => current.map((document) => (
      document.id === documentId ? { ...document, title } : document
    )));
  };

  const remove = async (documentId: string) => {
    await deleteDocument(auth.accessToken, documentId);
    setDocuments((current) => current.filter((document) => document.id !== documentId));
    if (selectedDocumentId === documentId) {
      setSelectedDocumentId(null);
    }
  };

  const logout = () => {
    writeAuth(null);
    setAuth(null);
    setDocuments([]);
    setSelectedDocumentId(null);
  };

  return (
    <div className="app-shell">
      <DocumentList
        documents={documents}
        selectedDocumentId={selectedDocument?.id ?? null}
        onSelect={setSelectedDocumentId}
        onCreate={create}
        onRename={rename}
        onDelete={remove}
      />

      <section className="main-panel">
        <div className="top-strip">
          <span>{auth.user.email}</span>
          <button className="icon-button" type="button" title="Log out" onClick={logout}>
            <LogOut size={17} />
          </button>
        </div>
        {error && <div className="error-banner">{error}</div>}
        {selectedDocument ? (
          <Editor
            key={selectedDocument.id}
            document={selectedDocument}
            token={auth.accessToken}
            user={auth.user}
            onDocumentChanged={() => loadDocs()}
          />
        ) : (
          <div className="empty-state">
            <h2>No document selected</h2>
            <p>Create a document to start collaborating.</p>
          </div>
        )}
      </section>
    </div>
  );
}
