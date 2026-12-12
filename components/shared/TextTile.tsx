import { FileText } from "lucide-react";
import { cn } from "@/lib/utils";

/** R1425: the first lines of a text post, at most six of them. */
export function tileLines(text: string) {
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 6)
    .join("\n")
    .slice(0, 280);
}

type Words = { title?: string | null; story?: string | null; hook?: string | null; targets?: readonly { caption?: string | null }[] };
/** R1425: the words a text post is made of: the first place's caption, else the creator's own words. */
export function postText(p: Words) {
  const own = (s: string | null | undefined) => (s && s.trim() ? s : null);
  return p.targets?.map((t) => own(t.caption)).find(Boolean) ?? own(p.story) ?? own(p.hook) ?? own(p.title) ?? "";
}

/**
 * R1425: stands where a thumbnail would be for a post with no file. No hooks, so server pages can render it.
 * Hidden from screen readers like the thumbnails it replaces (alt=""): the card around it names the post.
 */
export function TextTile({ text, className }: { text: string; className?: string }) {
  return (
    <div aria-hidden="true" data-text-tile="" className={cn("relative overflow-hidden bg-muted text-foreground [container-type:inline-size]", className)}>
      <p className="absolute inset-0 whitespace-pre-line break-words p-[8cqw] text-[clamp(7px,9cqw,15px)] font-medium leading-snug [mask-image:linear-gradient(to_bottom,black_70%,transparent)]">
        {tileLines(text) || "Text post"}
      </p>
    </div>
  );
}

/** R1445: stands where a thumbnail would be for a PDF document post (it has no picture and is not a video). */
export function DocTile({ className }: { className?: string }) {
  return (
    <span aria-hidden="true" data-doc-tile="" className={cn("grid place-items-center bg-secondary text-muted-foreground", className)}>
      <FileText className="h-[40%] max-h-10 w-[40%] max-w-10" />
    </span>
  );
}
