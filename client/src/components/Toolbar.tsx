import type { ReactNode } from "react";
import type { Editor } from "@tiptap/react";
import {
  Bold,
  Code2,
  Heading1,
  Heading2,
  Italic,
  List,
  Pilcrow,
  Underline
} from "lucide-react";

type ToolbarProps = {
  editor: Editor | null;
  disabled?: boolean;
};

type ToolButtonProps = {
  label: string;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
};

function ToolButton({ label, active, disabled, onClick, children }: ToolButtonProps) {
  return (
    <button
      className={`tool-button ${active ? "is-active" : ""}`}
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

export function Toolbar({ editor, disabled }: ToolbarProps) {
  if (!editor) {
    return <div className="toolbar" />;
  }

  const blocked = disabled || !editor.isEditable;

  return (
    <div className="toolbar" aria-label="Editor toolbar">
      <ToolButton
        label="Paragraph"
        active={editor.isActive("paragraph")}
        disabled={blocked}
        onClick={() => editor.chain().focus().setParagraph().run()}
      >
        <Pilcrow size={17} />
      </ToolButton>
      <ToolButton
        label="Heading 1"
        active={editor.isActive("heading", { level: 1 })}
        disabled={blocked}
        onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()}
      >
        <Heading1 size={18} />
      </ToolButton>
      <ToolButton
        label="Heading 2"
        active={editor.isActive("heading", { level: 2 })}
        disabled={blocked}
        onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
      >
        <Heading2 size={18} />
      </ToolButton>
      <span className="toolbar-separator" />
      <ToolButton
        label="Bold"
        active={editor.isActive("bold")}
        disabled={blocked}
        onClick={() => editor.chain().focus().toggleBold().run()}
      >
        <Bold size={17} />
      </ToolButton>
      <ToolButton
        label="Italic"
        active={editor.isActive("italic")}
        disabled={blocked}
        onClick={() => editor.chain().focus().toggleItalic().run()}
      >
        <Italic size={17} />
      </ToolButton>
      <ToolButton
        label="Underline"
        active={editor.isActive("underline")}
        disabled={blocked}
        onClick={() => editor.chain().focus().toggleUnderline().run()}
      >
        <Underline size={17} />
      </ToolButton>
      <span className="toolbar-separator" />
      <ToolButton
        label="Bullet list"
        active={editor.isActive("bulletList")}
        disabled={blocked}
        onClick={() => editor.chain().focus().toggleBulletList().run()}
      >
        <List size={17} />
      </ToolButton>
      <ToolButton
        label="Code block"
        active={editor.isActive("codeBlock")}
        disabled={blocked}
        onClick={() => editor.chain().focus().toggleCodeBlock().run()}
      >
        <Code2 size={17} />
      </ToolButton>
    </div>
  );
}
