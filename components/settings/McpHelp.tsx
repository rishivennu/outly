"use client";
/**
 * R1428: how to point an AI client at the Outlly MCP server (app/api/v1/mcp). One endpoint and one key, so this is
 * the endpoint, a copy button for each client's own config, and the plain-words list of what the tools do.
 */
import { useEffect, useId, useState } from "react";
import { Bot, Plug } from "lucide-react";
import { CopyButton } from "@/components/ui/copy-button";
import { CANONICAL_ORIGIN } from "@/lib/hosts";
import { cn } from "@/lib/utils";

const KEY = "outl_YOUR_KEY";

const TOOLS: { name: string; what: string }[] = [
  { name: "list_accounts", what: "The connected accounts a post can go to." },
  { name: "list_media", what: "Videos and images in your library, newest first." },
  { name: "list_posts", what: "Your posts with their status, time and captions." },
  { name: "get_post", what: "One post in full, with each platform's link or error." },
  { name: "create_post", what: "Make a draft or a text post, or book it for a time you agree on." },
  { name: "cancel_post", what: "Take a booked post off the schedule, or stop a send." },
  { name: "start_upload", what: "Start sending a video file to your library." },
  { name: "finish_upload", what: "Finish an upload and see when the file is ready." },
  { name: "next_queue_slot", what: "The earliest open time in your posting queue." },
];

type Client = { id: string; name: string; note: string; snippet: (url: string) => string; lang: string };

const CLIENTS: Client[] = [
  {
    id: "claude",
    name: "Claude Code",
    note: "Run this once in your terminal.",
    lang: "bash",
    snippet: (url) => `claude mcp add --transport http outlly ${url} --header "Authorization: Bearer ${KEY}"`,
  },
  {
    id: "cursor",
    name: "Cursor",
    note: "Add it to ~/.cursor/mcp.json, or .cursor/mcp.json in a project.",
    lang: "json",
    snippet: (url) =>
      JSON.stringify({ mcpServers: { outlly: { url, headers: { Authorization: `Bearer ${KEY}` } } } }, null, 2),
  },
  {
    id: "vscode",
    name: "VS Code",
    note: "Add it to .vscode/mcp.json. VS Code asks for the key the first time and keeps it out of the file.",
    lang: "json",
    snippet: (url) =>
      JSON.stringify(
        {
          inputs: [{ type: "promptString", id: "outlly-key", description: "Outlly API key", password: true }],
          servers: { outlly: { type: "http", url, headers: { Authorization: "Bearer ${input:outlly-key}" } } },
        },
        null,
        2,
      ),
  },
];

/** Always the www site (the apex redirects, and a POST does not survive that), except on a local copy. */
function useEndpoint() {
  const [origin, setOrigin] = useState(CANONICAL_ORIGIN);
  useEffect(() => {
    if (["localhost", "127.0.0.1"].includes(window.location.hostname)) setOrigin(window.location.origin);
  }, []);
  return `${origin}/api/v1/mcp`;
}

export function McpHelp() {
  const id = useId();
  const url = useEndpoint();
  const [open, setOpen] = useState(CLIENTS[0]!.id);
  const client = CLIENTS.find((c) => c.id === open) ?? CLIENTS[0]!;

  return (
    <div>
      <h3 className="flex items-center gap-2 text-[15px] font-semibold">
        <Bot className="h-4 w-4 text-muted-foreground" aria-hidden="true" /> AI assistants (MCP)
      </h3>
      <p className="mt-1 text-[13px] text-muted-foreground">
        Claude, Cursor, VS Code Copilot and other MCP clients can use Outlly with one of your API keys. They can read your accounts,
        media and posts, and draft, book or cancel a post. Your plan limits, platform rules and team role apply just as they do in the app.
      </p>

      <div className="mt-3">
        <p className="text-[13px] font-medium" id={`${id}-endpoint`}>Endpoint</p>
        <div className="mt-1 flex flex-wrap items-center gap-2" role="group" aria-labelledby={`${id}-endpoint`}>
          <code className="min-w-0 flex-1 break-all rounded-xl bg-muted/50 px-3 py-2 font-mono text-[13px]">{url}</code>
          <CopyButton text={url} label="Copy" what="Endpoint" variant="outline" className="h-11" />
        </div>
        <p className="mt-1 text-[13px] text-muted-foreground">Transport: streamable HTTP. Header: Authorization: Bearer followed by your key.</p>
      </div>

      <div className="mt-4" role="group" aria-label="Setup by client">
        <div className="flex flex-wrap gap-2">
          {CLIENTS.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => setOpen(c.id)}
              aria-pressed={c.id === client.id}
              className={cn(
                "h-11 rounded-xl px-4 text-[14px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                c.id === client.id ? "bg-foreground text-background" : "hairline hover:bg-muted/60",
              )}
            >
              {c.name}
            </button>
          ))}
        </div>
        <p className="mt-2 text-[13px] text-muted-foreground">{client.note}</p>
        <div className="mt-2 flex flex-wrap items-start gap-2">
          <pre
            tabIndex={0}
            role="region"
            aria-label={`${client.name} setup, ${client.lang}`}
            className="min-w-0 flex-1 overflow-x-auto rounded-xl bg-muted/50 px-3 py-2 font-mono text-[13px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <code>{client.snippet(url)}</code>
          </pre>
          <CopyButton text={() => client.snippet(url)} label="Copy" what={`${client.name} setup`} variant="outline" className="h-11" />
        </div>
        <p className="mt-2 text-[13px] text-muted-foreground">Put one of your keys above in place of {KEY}.</p>
      </div>

      <h4 className="mt-4 flex items-center gap-2 text-[14px] font-semibold">
        <Plug className="h-4 w-4 text-muted-foreground" aria-hidden="true" /> What it can do
      </h4>
      <ul className="mt-2 overflow-hidden rounded-2xl hairline" aria-label="MCP tools">
        {TOOLS.map((t, i) => (
          <li key={t.name} className={cn("flex flex-wrap items-baseline gap-x-3 gap-y-1 px-4 py-2", i > 0 && "border-t border-border/60")}>
            <code className="font-mono text-[13px] font-medium">{t.name}</code>
            <span className="text-[13px] text-muted-foreground">{t.what}</span>
          </li>
        ))}
      </ul>
      <p className="mt-3 text-[13px] text-muted-foreground">
        A refused call comes back as a message the assistant can read, so it can fix the time or the caption and try again.
      </p>
    </div>
  );
}
