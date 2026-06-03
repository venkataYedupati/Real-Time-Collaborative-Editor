export type DocumentRole = "owner" | "editor" | "viewer";

export type AuthUser = {
  id: string;
  email: string;
  name: string;
};

export type DocumentSummary = {
  id: string;
  title: string;
  role: DocumentRole;
  updatedAt: string;
  createdAt: string;
  ownerName: string;
};

export const roleRank: Record<DocumentRole, number> = {
  viewer: 1,
  editor: 2,
  owner: 3
};

export function canWrite(role: DocumentRole): boolean {
  return roleRank[role] >= roleRank.editor;
}

export function canAdmin(role: DocumentRole): boolean {
  return role === "owner";
}
