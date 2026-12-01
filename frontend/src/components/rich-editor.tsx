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
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { promptDialog } from "@/components/app-dialogs";

/**
 * Rich-text body editor for compose. Content is set once from `initialHTML`
 * (remount with a new `key` to load different content).
 */
export function RichEditor({ initialHTML, onChange, onReady, className }: {
  initialHTML: string;
  onChange: () => void;
  onReady: (editor: Editor) => void;
  className?: string;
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
      attributes: { class: "rich-editor min-h-60 px-3 py-2 text-sm outline-none", "aria-label": "Message" },
    },
  });

  useEffect(() => {
    if (editor) onReady(editor);
    // onReady is only relevant when the editor is created.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor]);

  if (!editor) return null;
  return (
    <div className={cn("flex min-h-0 flex-col rounded-md border", className)}>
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
    <div className="flex flex-wrap items-center gap-0.5 border-b px-1 py-1">
      <Fmt label="Bold (Ctrl+B)" active={s.bold} onClick={() => c().toggleBold().run()}><Bold /></Fmt>
      <Fmt label="Italic (Ctrl+I)" active={s.italic} onClick={() => c().toggleItalic().run()}><Italic /></Fmt>
      <Fmt label="Underline (Ctrl+U)" active={s.underline} onClick={() => c().toggleUnderline().run()}><Underline /></Fmt>
      <Fmt label="Strikethrough" active={s.strike} onClick={() => c().toggleStrike().run()}><Strikethrough /></Fmt>
      <span className="mx-1 h-4 w-px bg-border" />
      <Fmt label="Bulleted list" active={s.bullet} onClick={() => c().toggleBulletList().run()}><List /></Fmt>
      <Fmt label="Numbered list" active={s.ordered} onClick={() => c().toggleOrderedList().run()}><ListOrdered /></Fmt>
      <Fmt label="Quote" active={s.quote} onClick={() => c().toggleBlockquote().run()}><TextQuote /></Fmt>
      <Fmt label="Link" active={s.link} onClick={editLink}><LinkIcon /></Fmt>
      <span className="mx-1 h-4 w-px bg-border" />
      <Fmt label="Clear formatting" active={false} onClick={() => c().unsetAllMarks().clearNodes().run()}>
        <RemoveFormatting />
      </Fmt>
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
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={label}
          aria-pressed={active}
          onMouseDown={(e) => e.preventDefault()} // keep the editor selection
          onClick={onClick}
          className={cn(active && "bg-accent text-accent-foreground")}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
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
      let n = 1;
      node.forEach((item) => {
        const marker = node.type.name === "orderedList" ? `${n++}. ` : "- ";
        const itemLines: string[] = [];
        item.forEach((child) => walk(child, "", itemLines));
        itemLines.filter((l) => l !== "").forEach((l, i) => out.push(prefix + (i === 0 ? marker : "   ") + l));
      });
      out.push("");
      return;
    }
    default: {
      // Paragraph: keep hard breaks and append link targets.
      let text = "";
      node.descendants((child) => {
        if (child.type.name === "hardBreak") text += "\n";
        if (child.isText) {
          const link = child.marks.find((m) => m.type.name === "link");
          text += child.text ?? "";
          if (link && link.attrs.href && link.attrs.href !== child.text) text += ` <${link.attrs.href}>`;
        }
      });
      for (const line of text.split("\n")) out.push((prefix + line).trimEnd());
      out.push(prefix.trimEnd());
    }
  }
}
