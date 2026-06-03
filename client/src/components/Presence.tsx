import type { CSSProperties } from "react";
import type { CollaborationUser } from "../lib/yjs";

type PresenceProps = {
  collaborators: CollaborationUser[];
  localUser: CollaborationUser;
};

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join("");
}

export function Presence({ collaborators, localUser }: PresenceProps) {
  const users = [localUser, ...collaborators];

  return (
    <div className="presence" aria-label="Active collaborators">
      <div className="presence-stack">
        {users.slice(0, 6).map((user) => (
          <span
            key={`${user.id}-${user.email}`}
            className="avatar"
            title={user.name}
            style={{ "--avatar-color": user.color } as CSSProperties}
          >
            {initials(user.name)}
          </span>
        ))}
      </div>
      <span className="presence-count">
        {users.length === 1 ? "Only you" : `${users.length} active`}
      </span>
    </div>
  );
}
