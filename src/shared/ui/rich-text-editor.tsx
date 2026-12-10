import {
  forwardRef,
  useEffect,
  useId,
  useImperativeHandle,
  useRef,
  type ReactNode,
} from "react";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Placeholder from "@tiptap/extension-placeholder";
import { Bold, List, ListOrdered } from "lucide-react";
import { cn } from "@/shared/lib/cn";
import {
  isEmptyRichText,
  normalizeRichTextValue,
  RICH_TEXT_PROSE_CLASS,
  serializeRichTextValue,
} from "@/shared/lib/rich-text";
import { Button } from "@/shared/ui/button";

export type RichTextEditorHandle = {
  focus: () => void;
  clear: () => void;
  getEditor: () => Editor | null;
};

export type RichTextEditorProps = {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  editorClassName?: string;
  /** Formatting toolbar. Default true. */
  toolbar?: boolean;
  /**
   * Hint under the field. Pass `null` to hide.
   * Default explains Enter vs ⌘/Ctrl+Enter when `submitHint` is on.
   */
  hint?: string | null;
  /** Show “Enter — новая строка · ⌘/Ctrl+Enter — отправить”. */
  submitHint?: boolean;
  autoFocus?: boolean;
  id?: string;
  "aria-label"?: string;
  /** Native keydown from the editor surface (for ⌘/Ctrl+Enter submit, etc.). */
  onKeyDown?: (event: KeyboardEvent) => void;
  onEditorReady?: (editor: Editor) => void;
};

function ToolbarButton({
  label,
  active,
  disabled,
  onClick,
  children,
}: {
  label: string;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      className={cn(
        "size-7 text-muted-foreground",
        active && "bg-muted text-foreground",
      )}
      disabled={disabled}
      aria-label={label}
      title={label}
      aria-pressed={active}
      onMouseDown={(event) => {
        event.preventDefault();
        onClick();
      }}
    >
      {children}
    </Button>
  );
}

export const RichTextEditor = forwardRef<
  RichTextEditorHandle,
  RichTextEditorProps
>(function RichTextEditor(
  {
    value,
    onChange,
    placeholder,
    disabled = false,
    className,
    editorClassName,
    toolbar = true,
    hint,
    submitHint = false,
    autoFocus = false,
    id,
    "aria-label": ariaLabel,
    onKeyDown,
    onEditorReady,
  },
  ref,
) {
  const reactId = useId();
  const fieldId = id ?? `rich-text-${reactId}`;
  const onChangeRef = useRef(onChange);
  const onKeyDownRef = useRef(onKeyDown);

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  useEffect(() => {
    onKeyDownRef.current = onKeyDown;
  }, [onKeyDown]);

  const editor = useEditor({
    immediatelyRender: false,
    extensions: [
      StarterKit.configure({
        heading: false,
        blockquote: false,
        code: false,
        codeBlock: false,
        horizontalRule: false,
        strike: false,
        // Keep italic for paste compatibility; toolbar only exposes bold + lists.
        link: false,
      }),
      Placeholder.configure({
        placeholder: placeholder ?? "",
        emptyEditorClass: "is-editor-empty",
      }),
    ],
    content: normalizeRichTextValue(value) || "<p></p>",
    editable: !disabled,
    autofocus: autoFocus ? "end" : false,
    editorProps: {
      attributes: {
        id: fieldId,
        "aria-label": ariaLabel ?? placeholder ?? "Текст",
        class: cn(
          RICH_TEXT_PROSE_CLASS,
          "min-h-20 w-full px-2.5 py-2 outline-none",
          "focus-visible:outline-none",
          editorClassName,
        ),
      },
      handleDOMEvents: {
        keydown: (_view, event) => {
          const handler = onKeyDownRef.current;
          if (!handler) return false;
          handler(event);
          return event.defaultPrevented;
        },
      },
    },
    onUpdate: ({ editor: current }) => {
      onChangeRef.current(serializeRichTextValue(current.getHTML()));
    },
  });

  useImperativeHandle(
    ref,
    () => ({
      focus: () => {
        editor?.commands.focus("end");
      },
      clear: () => {
        if (!editor || editor.isEmpty) return;
        // emitUpdate so controlled parents receive "" if they still hold HTML.
        editor.commands.clearContent(true);
      },
      getEditor: () => editor,
    }),
    [editor],
  );

  useEffect(() => {
    if (!editor) return;
    onEditorReady?.(editor);
  }, [editor, onEditorReady]);

  useEffect(() => {
    if (!editor) return;
    editor.setEditable(!disabled);
  }, [editor, disabled]);

  useEffect(() => {
    if (!editor) return;
    // Clearing must use clearContent — setContent("<p></p>") can leave lists
    // and other nodes visually in place after a controlled reset.
    if (isEmptyRichText(value)) {
      if (!editor.isEmpty) {
        editor.commands.clearContent(false);
      }
      return;
    }
    const next = normalizeRichTextValue(value) || "<p></p>";
    const current = serializeRichTextValue(editor.getHTML());
    const incoming = serializeRichTextValue(next);
    if (current === incoming) return;
    editor.commands.setContent(next, { emitUpdate: false });
  }, [editor, value]);

  const resolvedHint =
    hint === null
      ? null
      : (hint ??
        (submitHint
          ? "Enter — новая строка · ⌘/Ctrl+Enter — отправить"
          : "Enter — новая строка · Shift+Enter — перенос в абзаце"));

  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <div
        className={cn(
          "overflow-hidden rounded-md border border-input bg-transparent shadow-xs transition-[color,box-shadow]",
          "focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50",
          "dark:bg-input/30",
          disabled && "cursor-not-allowed opacity-50",
        )}
      >
        {toolbar ? (
          <div className="flex items-center gap-0.5 border-b border-border/70 px-1 py-0.5">
            <ToolbarButton
              label="Жирный"
              active={editor?.isActive("bold")}
              disabled={disabled || !editor}
              onClick={() => editor?.chain().focus().toggleBold().run()}
            >
              <Bold className="size-3.5" />
            </ToolbarButton>
            <ToolbarButton
              label="Маркированный список"
              active={editor?.isActive("bulletList")}
              disabled={disabled || !editor}
              onClick={() => editor?.chain().focus().toggleBulletList().run()}
            >
              <List className="size-3.5" />
            </ToolbarButton>
            <ToolbarButton
              label="Нумерованный список"
              active={editor?.isActive("orderedList")}
              disabled={disabled || !editor}
              onClick={() => editor?.chain().focus().toggleOrderedList().run()}
            >
              <ListOrdered className="size-3.5" />
            </ToolbarButton>
          </div>
        ) : null}
        <EditorContent editor={editor} />
      </div>
      {resolvedHint ? (
        <p className="text-[11px] leading-snug text-muted-foreground">
          {resolvedHint}
        </p>
      ) : null}
    </div>
  );
});
