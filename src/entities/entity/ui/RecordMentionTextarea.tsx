import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Editor } from "@tiptap/react";
import { cn } from "@/shared/lib/cn";
import { getPersonInitials } from "@/shared/lib/person";
import {
  RichTextEditor,
  type RichTextEditorHandle,
} from "@/shared/ui/rich-text-editor";
import {
  filterMentionableUsers,
  findActiveMentionQuery,
  listMentionableUsers,
  type MentionableUser,
} from "../lib/record-mentions";
import type { Entity } from "../model/types";

type RecordMentionTextareaProps = {
  value: string;
  onChange: (value: string) => void;
  entities: readonly Entity[];
  className?: string;
  editorClassName?: string;
  placeholder?: string;
  disabled?: boolean;
  autoFocus?: boolean;
  id?: string;
  submitHint?: boolean;
  hint?: string | null;
  toolbar?: boolean;
  onKeyDown?: (event: KeyboardEvent) => void;
};

function readActiveMention(editor: Editor) {
  const { $from } = editor.state.selection;
  if (!$from.parent.isTextblock) return null;
  const textBefore = $from.parent.textBetween(
    0,
    $from.parentOffset,
    undefined,
    "\n",
  );
  const active = findActiveMentionQuery(textBefore, textBefore.length);
  if (!active) return null;
  return {
    ...active,
    from: $from.start() + active.start,
    to: $from.pos,
  };
}

/**
 * Rich-text composer with `@имя` autocomplete against system users.
 * Pick from the list to insert a stable full-name mention.
 */
export function RecordMentionTextarea({
  value,
  onChange,
  entities,
  className,
  editorClassName,
  onKeyDown,
  submitHint = true,
  hint,
  toolbar = true,
  ...rest
}: RecordMentionTextareaProps) {
  const editorRef = useRef<RichTextEditorHandle>(null);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [mention, setMention] = useState<{
    start: number;
    query: string;
    from: number;
    to: number;
  } | null>(null);

  const users = useMemo(() => listMentionableUsers(entities), [entities]);
  const suggestions = useMemo(
    () =>
      mention ? filterMentionableUsers(users, mention.query).slice(0, 8) : [],
    [mention, users],
  );
  const open = suggestions.length > 0;
  const highlightIndex =
    suggestions.length === 0 ? 0 : activeIndex % suggestions.length;

  const syncMention = useCallback((current: Editor | null) => {
    if (!current) {
      setMention(null);
      return;
    }
    setMention(readActiveMention(current));
  }, []);

  useEffect(() => {
    if (!editor) return;
    const update = () => syncMention(editor);
    editor.on("selectionUpdate", update);
    editor.on("update", update);
    update();
    return () => {
      editor.off("selectionUpdate", update);
      editor.off("update", update);
    };
  }, [editor, syncMention]);

  function pick(user: MentionableUser) {
    const editor = editorRef.current?.getEditor();
    if (!editor) return;
    const active = readActiveMention(editor) ?? mention;
    if (!active) return;

    const after = editor.state.doc.textBetween(
      active.to,
      Math.min(active.to + 1, editor.state.doc.content.size),
      "\n",
      "\n",
    );
    const needsSpace = after.length === 0 || !/^\s/.test(after);
    const chunk = needsSpace ? `@${user.name} ` : `@${user.name}`;

    editor
      .chain()
      .focus()
      .insertContentAt({ from: active.from, to: active.to }, chunk)
      .run();
    setMention(null);
  }

  function handleKeyDown(event: KeyboardEvent) {
    if (open) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setActiveIndex((index) => (index + 1) % suggestions.length);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setActiveIndex(
          (index) => (index - 1 + suggestions.length) % suggestions.length,
        );
        return;
      }
      if (event.key === "Enter" && !event.metaKey && !event.ctrlKey) {
        const selected = suggestions[highlightIndex];
        if (selected) {
          event.preventDefault();
          pick(selected);
          return;
        }
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setMention(null);
        return;
      }
      if (event.key === "Tab") {
        const selected = suggestions[highlightIndex];
        if (selected) {
          event.preventDefault();
          pick(selected);
          return;
        }
      }
    }
    onKeyDown?.(event);
  }

  return (
    <div className={cn("relative", className)}>
      <RichTextEditor
        ref={editorRef}
        value={value}
        onChange={onChange}
        toolbar={toolbar}
        submitHint={submitHint}
        hint={hint}
        editorClassName={editorClassName}
        onKeyDown={handleKeyDown}
        onEditorReady={setEditor}
        {...rest}
      />
      {open ? (
        <ul
          role="listbox"
          aria-label="Упомянуть пользователя"
          className="absolute bottom-full left-0 z-50 mb-1 max-h-56 w-full min-w-[14rem] overflow-auto rounded-md border border-border bg-popover p-1 shadow-md"
        >
          {suggestions.map((user, index) => (
            <li key={user.id}>
              <button
                type="button"
                role="option"
                aria-selected={index === highlightIndex}
                className={cn(
                  "flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm",
                  index === highlightIndex
                    ? "bg-accent text-accent-foreground"
                    : "hover:bg-muted/60",
                )}
                onMouseDown={(event) => {
                  event.preventDefault();
                  pick(user);
                }}
              >
                <span
                  aria-hidden
                  className="inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-[10px] font-semibold text-primary"
                >
                  {getPersonInitials(user.name)}
                </span>
                <span className="truncate">@{user.name}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
