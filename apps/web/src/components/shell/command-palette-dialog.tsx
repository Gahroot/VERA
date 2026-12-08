import { Command } from "cmdk";
import { type LucideIcon, MessageCircle, MessagesSquare, Plus, Search, X } from "lucide-react";
import { useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { DialogClose, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { listConversations } from "@/lib/conversations";
import { iconMap } from "./app-shell";
import { ASK_HREF, NAVIGATION } from "./navigation";

/** How many recent conversations the palette offers. */
const RECENT_LIMIT = 6;

export interface PaletteCommand {
  id: string;
  label: string;
  keywords: readonly string[];
  href: string;
  icon: LucideIcon;
  group: PaletteGroup;
}

type PaletteGroup = "Actions" | "Go to" | "Recent conversations";
const GROUP_ORDER: readonly PaletteGroup[] = ["Actions", "Go to", "Recent conversations"];

/**
 * 1 when every whitespace-separated term of `search` appears, case-insensitively, in the
 * command's words (its label and keywords); else 0. An empty search matches everything.
 */
export function commandMatchScore(words: readonly string[], search: string): number {
  const terms = search.toLowerCase().split(/\s+/u).filter(Boolean);
  if (terms.length === 0) return 1;
  const haystack = words.join(" ").toLowerCase();
  return terms.every((term) => haystack.includes(term)) ? 1 : 0;
}

function commands(): PaletteCommand[] {
  return [
    { id: "action:new-chat", label: "New chat", keywords: ["ask", "vera", "conversation", "start"], href: `${ASK_HREF}?new=1`, icon: Plus, group: "Actions" },
    ...NAVIGATION.map((n) => ({ id: `nav:${n.href}`, label: n.label, keywords: n.keywords, href: n.href, icon: iconMap[n.icon], group: "Go to" as const })),
    ...listConversations()
      .slice(0, RECENT_LIMIT)
      .map((c) => ({ id: `chat:${c.id}`, label: c.title, keywords: ["chat", "conversation"], href: `${ASK_HREF}/${c.id}`, icon: MessagesSquare, group: "Recent conversations" as const })),
  ];
}

/** The palette's dialog content: navigate, start a chat, reopen one, or ask VERA what you typed. */
export function CommandPaletteDialog({ open, setOpen }: Readonly<{ open: boolean; setOpen: (open: boolean) => void }>) {
  const navigate = useNavigate();
  const inputRef = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState("");
  const list = open ? commands() : [];
  const typed = search.trim();

  function go(href: string): void {
    setOpen(false);
    setSearch("");
    navigate(href);
  }

  return (
    <DialogContent
      bare
      showCloseButton={false}
      overlayClassName="fixed inset-0 z-50 bg-black/35"
      className="glass-strong fixed top-[12vh] left-1/2 z-50 w-[min(36rem,calc(100%-2rem))] -translate-x-1/2 rounded-[var(--radius-card)] p-4 outline-none"
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        inputRef.current?.focus();
      }}
    >
      <div className="flex items-center justify-between gap-4 pb-3">
        <div>
          <DialogTitle bare className="text-lg font-semibold">
            Commands
          </DialogTitle>
          <DialogDescription bare className="text-sm text-muted-foreground">
            Go to a page, reopen a conversation, or ask VERA what you type.
          </DialogDescription>
        </div>
        <DialogClose className="grid size-11 place-items-center rounded-full hover:bg-[var(--glass-hover)]" aria-label="Close commands">
          <X className="size-5" aria-hidden="true" />
        </DialogClose>
      </div>
      <Command label="Commands" filter={(_value, term, keywords) => commandMatchScore(keywords ?? [], term)}>
        <div className="flex items-center gap-2 rounded-full bg-[var(--glass-hover)] px-4" data-slot="command-input-wrapper">
          <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <Command.Input
            ref={inputRef}
            value={search}
            onValueChange={setSearch}
            className="min-h-11 w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground"
            placeholder="Type a command, a page, or a question…"
          />
        </div>
        <Command.List className="max-h-[min(26rem,60dvh)] overflow-y-auto pt-2">
          <Command.Empty className="px-3 py-6 text-center text-sm text-muted-foreground">No matches</Command.Empty>
          {typed ? (
            <Command.Group heading="Ask" className="[&_[cmdk-group-heading]]:px-3 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:text-muted-foreground" forceMount>
              <Command.Item
                value="action:ask"
                forceMount
                onSelect={() => go(`${ASK_HREF}?q=${encodeURIComponent(typed)}`)}
                className="flex min-h-11 cursor-pointer items-center gap-3 rounded-[var(--radius-panel)] px-3 text-sm font-medium data-[selected=true]:bg-[var(--glass-hover)]"
              >
                <MessageCircle className="size-4 shrink-0 text-primary" aria-hidden="true" />
                <span className="truncate">
                  Ask VERA: <span className="text-muted-foreground">{typed}</span>
                </span>
              </Command.Item>
            </Command.Group>
          ) : null}
          {GROUP_ORDER.map((group) => {
            const groupCommands = list.filter((c) => c.group === group);
            if (groupCommands.length === 0) return null;
            return (
              <Command.Group
                key={group}
                heading={group}
                className="[&_[cmdk-group-heading]]:px-3 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:text-muted-foreground"
              >
                {groupCommands.map((command) => {
                  const Icon = command.icon;
                  return (
                    <Command.Item
                      key={command.id}
                      value={command.id}
                      keywords={[command.label, ...command.keywords]}
                      onSelect={() => go(command.href)}
                      className="flex min-h-11 cursor-pointer items-center gap-3 rounded-[var(--radius-panel)] px-3 text-sm font-medium data-[selected=true]:bg-[var(--glass-hover)]"
                    >
                      <Icon className="size-4 shrink-0" aria-hidden="true" />
                      <span className="truncate">{command.label}</span>
                    </Command.Item>
                  );
                })}
              </Command.Group>
            );
          })}
        </Command.List>
      </Command>
    </DialogContent>
  );
}
