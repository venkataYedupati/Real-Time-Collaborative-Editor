const API_URL = import.meta.env.VITE_API_URL ?? "http://localhost:4000";

export type AuthUser = {
  id: string;
  email: string;
  name: string;
};

export type AuthResponse = {
  user: AuthUser;
  accessToken: string;
  refreshToken: string;
  refreshExpiresAt: string;
};

export type DocumentRole = "owner" | "editor" | "viewer";

export type DocumentSummary = {
  id: string;
  title: string;
  role: DocumentRole;
  updatedAt: string;
  createdAt: string;
  ownerName: string;
};

export type VersionSummary = {
  id: string;
  name: string;
  createdBy: string | null;
  createdAt: string;
};

type RequestOptions = {
  method?: string;
  token?: string;
  body?: Record<string, unknown>;
};

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const response = await fetch(`${API_URL}${path}`, {
    method: options.method ?? "GET",
    headers: {
      "Content-Type": "application/json",
      ...(options.token ? { Authorization: `Bearer ${options.token}` } : {})
    },
    body: options.body ? JSON.stringify(options.body) : undefined
  });

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.error ?? "Request failed");
  }

  return payload as T;
}

export function register(email: string, name: string, password: string): Promise<AuthResponse> {
  return request<AuthResponse>("/api/auth/register", {
    method: "POST",
    body: { email, name, password }
  });
}

export function login(email: string, password: string): Promise<AuthResponse> {
  return request<AuthResponse>("/api/auth/login", {
    method: "POST",
    body: { email, password }
  });
}

export function refresh(refreshToken: string): Promise<AuthResponse> {
  return request<AuthResponse>("/api/auth/refresh", {
    method: "POST",
    body: { refreshToken }
  });
}

export function listDocuments(token: string): Promise<{ documents: DocumentSummary[] }> {
  return request<{ documents: DocumentSummary[] }>("/api/documents", { token });
}

export function createDocument(token: string, title: string): Promise<{ document: DocumentSummary }> {
  return request<{ document: DocumentSummary }>("/api/documents", {
    method: "POST",
    token,
    body: { title }
  });
}

export function renameDocument(token: string, documentId: string, title: string): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(`/api/documents/${documentId}`, {
    method: "PATCH",
    token,
    body: { title }
  });
}

export function deleteDocument(token: string, documentId: string): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(`/api/documents/${documentId}`, {
    method: "DELETE",
    token
  });
}

export function shareDocument(
  token: string,
  documentId: string,
  email: string,
  role: "editor" | "viewer"
): Promise<{ collaborator: AuthUser; role: DocumentRole }> {
  return request<{ collaborator: AuthUser; role: DocumentRole }>(
    `/api/documents/${documentId}/share`,
    {
      method: "POST",
      token,
      body: { email, role }
    }
  );
}

export function listVersions(token: string, documentId: string): Promise<{ versions: VersionSummary[] }> {
  return request<{ versions: VersionSummary[] }>(`/api/documents/${documentId}/versions`, {
    token
  });
}

export function saveVersion(
  token: string,
  documentId: string,
  name: string
): Promise<{ version: VersionSummary }> {
  return request<{ version: VersionSummary }>(`/api/documents/${documentId}/versions`, {
    method: "POST",
    token,
    body: { name }
  });
}

export function wsUrl(documentId: string, token: string): string {
  const configured = import.meta.env.VITE_WS_URL ?? API_URL.replace(/^http/, "ws");
  const url = new URL(`/ws/documents/${documentId}`, configured);
  url.searchParams.set("token", token);
  return url.toString();
}
