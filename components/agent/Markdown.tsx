"use client";
import { memo, useMemo, type ReactNode } from "react";
import Link from "next/link";
import { cn } from "@/lib/utils";
import { isExternalHref, parseMarkdown, type Align, type Block, type Inline, type ListBlock } from "./markdown-core";

const LINK = "font-medium underline underline-offset-2";
const WRAP = "[overflow-wrap:anywhere]";
const CELL = "px-2 py-1.5 border-b border-border/60 align-top";
const ALIGN: Record<string, string> = { left: "text-left", center: "text-center", right: "text-right" };

function inline(tokens: Inline[]): ReactNode[] {
  return tokens.map((t, i) => {
    switch (t.t) {
      case "text":
        return t.v;
      case "br":
        return <br key={i} />;
      case "strong":
        return <strong key={i} className="font-semibold">{inline(t.c)}</strong>;
      case "em":
        return <em key={i}>{inline(t.c)}</em>;
      case "code":
        return <code key={i} className="rounded bg-secondary px-1 py-0.5 font-mono text-[13px]">{t.v}</code>;
      case "link":
        return isExternalHref(t.href) ? (
          <a key={i} href={t.href} target="_blank" rel="noopener noreferrer" className={LINK}>{inline(t.c)}</a>
        ) : (
          <Link key={i} href={t.href} className={LINK}>{inline(t.c)}</Link>
        );
    }
  });
}

function list(b: ListBlock, key?: number): ReactNode {
  const items = b.items.map((it, i) => (
    <li key={i} className={WRAP}>
      {inline(it.c)}
      {it.sub ? list(it.sub) : null}
    </li>
  ));
  return b.t === "ol" ? (
    <ol key={key} start={b.start !== 1 ? b.start : undefined} className="list-decimal space-y-1 pl-5">{items}</ol>
  ) : (
    <ul key={key} className="list-disc space-y-1 pl-5">{items}</ul>
  );
}

const alignClass = (a: Align | undefined) => (a ? ALIGN[a] : "text-left");

function block(b: Block, i: number): ReactNode {
  switch (b.t) {
    case "p":
      return <p key={i} className={WRAP}>{inline(b.c)}</p>;
    case "h":
      return <p key={i} data-level={b.level} className={cn("font-semibold", WRAP)}>{inline(b.c)}</p>;
    case "ul":
    case "ol":
      return list(b, i);
    case "code":
      return (
        <pre key={i} tabIndex={0} aria-label="Code" className="overflow-x-auto rounded-xl bg-secondary/60 p-3 text-[13px] leading-5">
          <code className="font-mono">{b.v}</code>
        </pre>
      );
    case "quote":
      return (
        <blockquote key={i} className={cn("space-y-2 border-l-2 border-border/70 pl-3 text-muted-foreground", WRAP)}>{b.c.map(block)}</blockquote>
      );
    case "hr":
      return <hr key={i} className="border-border/60" />;
    case "table":
      return (
        <div key={i} role="region" aria-label="Table" tabIndex={0} className="max-w-full overflow-x-auto">
          <table className="w-full border-collapse text-[13px] leading-5">
            <thead>
              <tr>
                {b.head.map((c, j) => (
                  <th key={j} scope="col" className={cn(CELL, "font-semibold", alignClass(b.align[j]))}>{inline(c)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {b.rows.map((r, k) => (
                <tr key={k}>
                  {r.map((c, j) => (
                    <td key={j} className={cn(CELL, alignClass(b.align[j]))}>{inline(c)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
  }
}

export const Markdown = memo(function Markdown({ text, className }: { text: string; className?: string }) {
  const blocks = useMemo(() => parseMarkdown(text), [text]);
  return <div className={cn("min-w-0 space-y-2 text-[15px] leading-6", className)}>{blocks.map(block)}</div>;
});
