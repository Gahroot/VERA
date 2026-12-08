/**
 * The conversation list (a port of the glass conversation panel): New chat, search, and
 * borderless rows (title, then time and turn count) with one actions button that opens Rename
 * and Delete on a line below, so actions never cover the title. Narrow screens get a sheet.
 */
import { Check, Download, Ellipsis, MessagesSquare, Pencil, Search, SquarePen, Trash2, X } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { type Conversation, deleteConversation, isToday, relativeTime, renameConversation, useConversations } from "@/lib/conversations";
import { cn } from "@/lib/utils";

interface PanelProps {
  activeId: string | null;
  onSelect: (id: string) => void;
  onNew: () => void;
}

/** In the sheet, choosing a row or New chat also closes the sheet. */
function Wrap({ mobile, children }: { mobile: boolean; children: ReactNode }) {
  return mobile ? <SheetClose asChild>{children}</SheetClose> : <>{children}</>;
}

function turnCount(n: number): string {
  return `${n} ${n === 1 ? "question" : "questions"}`;
}

function ConversationList({ activeId, onSelect, onNew, mobile = false }: PanelProps & { mobile?: boolean }) {
  const all = useConversations();
  const [query, setQuery] = useState("");
  const [actionsOpenId, setActionsOpenId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const q = query.trim().toLowerCase();
  const items = q ? all.filter((c) => c.title.toLowerCase().includes(q) || c.turns.some((t) => t.question.toLowerCase().includes(q))) : all;
  const today = items.filter((c) => isToday(c.updatedAt));
  const earlier = items.filter((c) => !isToday(c.updatedAt));

  const save = (id: string) => {
    renameConversation(id, draft);
    setEditingId(null);
  };

  const row = (c: Conversation) => {
    const active = c.id === activeId;
    const actionsOpen = c.id === actionsOpenId;
    return (
      <li key={c.id} className={cn("group rounded-[var(--radius-panel)] transition-[background-color,box-shadow] duration-[var(--duration-fast)]", active ? "bg-[var(--glass-selected)] shadow-[var(--glass-rim-small)]" : "hover:bg-[var(--glass-hover)]")}>
        {editingId === c.id ? (
          <div className="flex items-center gap-1 p-2">
            <input
              value={draft}
              autoFocus
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") save(c.id);
                if (e.key === "Escape") setEditingId(null);
              }}
              maxLength={120}
              aria-label="Conversation title"
              className="min-w-0 flex-1 rounded-[var(--radius-control)] border border-ring bg-[var(--surface)] px-2 py-1 text-sm"
            />
            <button type="button" aria-label="Save title" onClick={() => save(c.id)} className="grid size-11 place-items-center rounded-full text-primary hover:bg-[var(--glass-hover)]">
              <Check className="size-4" aria-hidden="true" />
            </button>
            <button type="button" aria-label="Cancel rename" onClick={() => setEditingId(null)} className="grid size-11 place-items-center rounded-full text-muted-foreground hover:bg-[var(--glass-hover)]">
              <X className="size-4" aria-hidden="true" />
            </button>
          </div>
        ) : (
          <>
            <div className="relative">
              <Wrap mobile={mobile}>
                <button type="button" aria-current={active ? "page" : undefined} onClick={() => onSelect(c.id)} className="w-full px-3 py-2 pe-11 text-left">
                  <span className={cn("block truncate text-sm text-foreground", active ? "font-semibold" : "font-medium")} id={`conversation-title-${c.id}`}>
                    {c.title}
                  </span>
                  <span className="mt-0.5 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                    <time dateTime={c.updatedAt} title={new Date(c.updatedAt).toLocaleString()}>
                      {relativeTime(c.updatedAt)}
                    </time>
                    <span aria-hidden="true">·</span>
                    <span>{turnCount(c.turns.length)}</span>
                  </span>
                </button>
              </Wrap>
              <button
                type="button"
                aria-controls={actionsOpen ? `conversation-actions-${c.id}` : undefined}
                aria-describedby={`conversation-title-${c.id}`}
                aria-expanded={actionsOpen}
                aria-label="Conversation actions"
                onClick={() => setActionsOpenId(actionsOpen ? null : c.id)}
                className={cn(
                  "absolute end-0 top-1/2 grid size-11 -translate-y-1/2 place-items-center rounded-full text-muted-foreground transition-opacity duration-[var(--duration-fast)] hover:bg-[var(--glass-hover)] hover:text-foreground",
                  actionsOpen || active
                    ? "opacity-100"
                    : "pointer-events-none opacity-0 group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100",
                )}
              >
                <Ellipsis className="size-4" aria-hidden="true" />
              </button>
            </div>
            {actionsOpen ? (
              <div className="flex items-center gap-0.5 px-1.5 pb-1" id={`conversation-actions-${c.id}`}>
                <button
                  type="button"
                  aria-label="Rename conversation"
                  onClick={() => {
                    setActionsOpenId(null);
                    setEditingId(c.id);
                    setDraft(c.title);
                  }}
                  className="grid size-11 place-items-center rounded-full text-muted-foreground hover:bg-[var(--glass-hover)] hover:text-foreground"
                >
                  <Pencil className="size-3.5" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  aria-label="Export conversation JSON"
                  title="Export conversation JSON"
                  onClick={() => {
                    const url = URL.createObjectURL(new Blob([JSON.stringify(c, null, 2)], { type: "application/json" }));
                    const link = document.createElement("a");
                    link.href = url;
                    link.download = `vera-conversation-${c.id}.json`;
                    link.click();
                    // Let the browser start the download before releasing the URL.
                    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
                    setActionsOpenId(null);
                  }}
                  className="grid size-11 place-items-center rounded-full text-muted-foreground hover:bg-[var(--glass-hover)] hover:text-foreground"
                >
                  <Download className="size-4" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  aria-label="Delete conversation"
                  onClick={() => {
                    setActionsOpenId(null);
                    deleteConversation(c.id);
                    if (active) onNew();
                  }}
                  className="grid size-11 place-items-center rounded-full text-muted-foreground hover:bg-[var(--glass-hover)] hover:text-destructive"
                >
                  <Trash2 className="size-3.5" aria-hidden="true" />
                </button>
              </div>
            ) : null}
          </>
        )}
      </li>
    );
  };

  return (
    <>
      <div className="grid gap-1 p-2">
        <p className="m-0 px-3 pt-1 pb-1 text-[0.9375rem] font-semibold text-foreground">Conversations</p>
        <Wrap mobile={mobile}>
          <button className="flex h-11 items-center gap-3 rounded-[var(--radius-panel)] px-3 text-sm font-medium text-foreground hover:bg-[var(--glass-hover)]" onClick={onNew} type="button">
            <SquarePen className="size-4 shrink-0" aria-hidden="true" />
            New chat
          </button>
        </Wrap>
        <label className="relative block">
          <span className="sr-only">Search conversations</span>
          <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search conversations"
            className={cn("h-11 w-full rounded-full border-0 bg-[var(--glass-hover)] ps-9 text-sm text-foreground outline-none placeholder:text-muted-foreground", query ? "pe-11" : "pe-4")}
          />
          {query.length > 0 ? (
            <button type="button" aria-label="Clear search" onClick={() => setQuery("")} className="absolute end-0 top-0 grid size-11 place-items-center rounded-full text-muted-foreground hover:text-foreground">
              <X className="size-4" aria-hidden="true" />
            </button>
          ) : null}
        </label>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {items.length === 0 ? <p className="px-2 py-3 text-sm text-muted-foreground">{q ? "No conversations found." : "Your conversations will appear here."}</p> : null}
        {[["Today", today] as const, ["Earlier", earlier] as const].map(([label, group]) =>
          group.length ? (
            <section key={label} aria-label={label}>
              <p className="m-0 px-3 pt-2 pb-1 text-xs font-medium text-muted-foreground">{label}</p>
              <ul className="m-0 list-none space-y-1 p-0">{group.map(row)}</ul>
            </section>
          ) : null,
        )}
      </div>
    </>
  );
}

/** Desktop: a floating glass panel. Narrow screens: a Conversations button and New chat. */
export function ConversationPanel(props: PanelProps) {
  return (
    <>
      <div className="flex shrink-0 items-center justify-between gap-2 px-3 py-1.5 lg:hidden">
        <Sheet>
          <SheetTrigger asChild>
            <button type="button" className="glass-control flex min-h-11 min-w-0 items-center gap-2 rounded-full px-4 text-sm font-semibold text-foreground">
              <MessagesSquare className="size-4 shrink-0" aria-hidden="true" />
              <span className="truncate">Conversations</span>
            </button>
          </SheetTrigger>
          <SheetContent className="flex flex-col p-0 pt-14">
            <SheetTitle className="sr-only">Conversations</SheetTitle>
            <SheetDescription className="sr-only">Start a new chat or reopen an earlier one.</SheetDescription>
            <ConversationList {...props} mobile />
          </SheetContent>
        </Sheet>
        <button type="button" aria-label="New chat" onClick={props.onNew} className="glass-control grid size-11 shrink-0 place-items-center rounded-full text-foreground">
          <SquarePen className="size-[1.125rem]" aria-hidden="true" />
        </button>
      </div>
      <aside aria-label="Conversations" className="hidden w-64 shrink-0 py-2 ps-2 lg:block">
        <nav aria-label="Conversation list" className="glass flex h-full flex-col overflow-hidden rounded-[var(--radius-card)]">
          <ConversationList {...props} />
        </nav>
      </aside>
    </>
  );
}
