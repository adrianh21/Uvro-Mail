import { useEffect } from "react";
import { EditorContent, useEditor, useEditorState, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { Placeholder } from "@tiptap/extensions";
import {
  Bold,
  Italic,
  Link as LinkIcon,
  List,
  ListOrdered,
  RemoveFormatting,
  Strikethrough,
  TextQuote,
  Underline,
} from "lucide-react";
import { IconButton } from "@/components/tip";
import { cn } from "@/lib/utils";
import { promptDialog } from "@/components/app-dialogs";

/**
 * Rich-text body editor for compose. Content is set once from `initialHTML`
 * (remount with a new `key` to load different content).
 */
export function RichEditor({ initialHTML, onChange, onReady, className, editable = true }: {
  initialHTML: string;
  onChange: () => void;
  onReady: (editor: Editor) => void;
  className?: string;
  /** False while the message is on its way out, so nothing typed is lost. */
  editable?: boolean;
}) {
  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: false,
        codeBlock: false,
        horizontalRule: false,
        link: { openOnClick: false, autolink: true, defaultProtocol: "https" },
      }),
      Placeholder.configure({ placeholder: "Write your message…" }),
    ],
    // The editor wants a paragraph at the end. Adding it here means opening a
    // reply doesn't count as editing it.
    content: /<\/(blockquote|ul|ol)>\s*$/.test(initialHTML) ? initialHTML + "<p></p>" : initialHTML,
    onUpdate: () => onChange(),
    editorProps: {
      attributes: { class: "rich-editor min-h-full px-4 py-3 text-sm leading-relaxed outline-none", "aria-label": "Message" },
    },
  });

  useEffect(() => {
    if (editor) onReady(editor);
    // onReady is only relevant when the editor is created.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor]);

  // Set apart from useEditor so a change here can never rebuild the editor.
  useEffect(() => {
    if (editor && editor.isEditable !== editable) editor.setEditable(editable);
  }, [editor, editable]);

  if (!editor) return null;
  return (
    <div className={cn("flex min-h-0 flex-col overflow-hidden rounded-lg border bg-background", className)}>
      <FormatBar editor={editor} />
      <EditorContent editor={editor} className="min-h-0 flex-1 overflow-y-auto" />
    </div>
  );
}

function FormatBar({ editor }: { editor: Editor }) {
  const s = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e.isActive("bold"),
      italic: e.isActive("italic"),
      underline: e.isActive("underline"),
      strike: e.isActive("strike"),
      bullet: e.isActive("bulletList"),
      ordered: e.isActive("orderedList"),
      quote: e.isActive("blockquote"),
      link: e.isActive("link"),
    }),
  });

  async function editLink() {
    const current = editor.getAttributes("link").href as string | undefined;
    const url = await promptDialog({
      title: current ? "Edit link" : "Add link",
      label: "Link URL",
      defaultValue: current ?? "https://",
      placeholder: "https://example.com",
      confirmLabel: "Save",
      clearLabel: current ? "Remove link" : undefined,
    });
    if (url === null) return;
    const chain = editor.chain().focus().extendMarkRange("link");
    if (url.trim() === "") chain.unsetLink().run();
    else chain.setLink({ href: url.trim() }).run();
  }

  const c = () => editor.chain().focus();
  return (
    <div role="group" aria-label="Formatting" className="flex shrink-0 flex-wrap items-center gap-1.5 border-b bg-muted/45 px-2 py-1.5">
      <div role="group" aria-label="Text style" className="flex items-center gap-0.5">
        <Fmt label="Bold (Ctrl+B)" active={s.bold} onClick={() => c().toggleBold().run()}><Bold /></Fmt>
        <Fmt label="Italic (Ctrl+I)" active={s.italic} onClick={() => c().toggleItalic().run()}><Italic /></Fmt>
        <Fmt label="Underline (Ctrl+U)" active={s.underline} onClick={() => c().toggleUnderline().run()}><Underline /></Fmt>
        <Fmt label="Strikethrough" active={s.strike} onClick={() => c().toggleStrike().run()}><Strikethrough /></Fmt>
      </div>
      <div role="group" aria-label="Lists and quotes" className="flex items-center gap-0.5 border-l pl-1.5">
        <Fmt label="Bulleted list" active={s.bullet} onClick={() => c().toggleBulletList().run()}><List /></Fmt>
        <Fmt label="Numbered list" active={s.ordered} onClick={() => c().toggleOrderedList().run()}><ListOrdered /></Fmt>
        <Fmt label="Quote" active={s.quote} onClick={() => c().toggleBlockquote().run()}><TextQuote /></Fmt>
      </div>
      <div role="group" aria-label="Links and cleanup" className="flex items-center gap-0.5 border-l pl-1.5">
        <Fmt label="Link" active={s.link} onClick={editLink}><LinkIcon /></Fmt>
        <Fmt label="Clear formatting" active={false} onClick={() => c().unsetAllMarks().clearNodes().run()}>
          <RemoveFormatting />
        </Fmt>
      </div>
    </div>
  );
}

function Fmt({ label, active, onClick, children }: {
  label: string;
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <IconButton
      label={label}
      aria-pressed={active}
      onMouseDown={(e) => e.preventDefault()} // keep the editor selection
      onClick={onClick}
      className={cn(active && "bg-accent text-accent-foreground")}
    >
      {children}
    </IconButton>
  );
}

/** Plain-text alternative for the HTML body, keeping quotes recognisable. */
export function editorPlainText(editor: Editor): string {
  const lines: string[] = [];
  editor.state.doc.forEach((node) => walk(node, "", lines));
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
}

type PMNode = Parameters<Parameters<Editor["state"]["doc"]["forEach"]>[0]>[0];

function walk(node: PMNode, prefix: string, out: string[]) {
  switch (node.type.name) {
    case "blockquote":
      node.forEach((child) => walk(child, prefix + "> ", out));
      return;
    case "bulletList":
    case "orderedList": {
      const ordered = node.type.name === "orderedList";
      let n = 1;
      node.forEach((item) => {
        const marker = ordered ? `${n++}. ` : "- ";
        // The item's own text takes the marker; a nested list hangs under it.
        let marked = false;
        item.forEach((child) => {
          const nested = child.type.name === "bulletList" || child.type.name === "orderedList";
          const lines: string[] = [];
          walk(child, nested ? prefix + "   " : "", lines);
          for (const line of lines) {
            if (nested) out.push(line);
            else if (line === "") continue;
            else if (marked) out.push((prefix + "   " + line).trimEnd());
            else {
              out.push((prefix + marker + line).trimEnd());
              marked = true;
            }
          }
        });
      });
      out.push("");
      return;
    }
    default: {
      // Paragraph: keep hard breaks and append link targets.
      let text = "";
      let lastHref = "";
      node.descendants((child) => {
        if (child.type.name === "hardBreak") {
          text += "\n";
          lastHref = "";
          return;
        }
        if (!child.isText) return;
        const link = child.marks.find((m) => m.type.name === "link");
        const href = typeof link?.attrs.href === "string" ? link.attrs.href : "";
        text += child.text ?? "";
        // One link can span several text nodes; name its target only once.
        if (href && href !== lastHref && href !== child.text) text += ` <${href}>`;
        lastHref = href;
      });
      for (const line of text.split("\n")) out.push((prefix + line).trimEnd());
      out.push(prefix.trimEnd());
    }
  }
}
