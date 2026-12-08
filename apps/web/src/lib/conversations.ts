/**
 * Ask VERA's conversations, kept in this browser (localStorage `vera.conversations.v1`).
 * Each turn stores the question, the engine's result and its streamed steps, so a past
 * conversation reopens with its investigations exactly as they were.
 */
import { useSyncExternalStore } from "react";
import type { InvestigationResult, InvestigationStep } from "@vera/investigation";

export const CONVERSATIONS_KEY = "vera.conversations.v1";
const EVENT = "vera-conversations";
/** Oldest conversations go first when storage runs out. */
const KEEP_AT_MOST = 40;

export interface ConversationTurn {
  question: string;
  result: InvestigationResult;
  steps: InvestigationStep[];
  at: string;
}

export interface Conversation {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  turns: ConversationTurn[];
}

let cache: Conversation[] | null = null;

function read(): Conversation[] {
  if (cache) return cache;
  try {
    const raw = localStorage.getItem(CONVERSATIONS_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    cache = Array.isArray(parsed) ? (parsed as Conversation[]).filter((c) => c && typeof c.id === "string" && Array.isArray(c.turns)) : [];
  } catch {
    cache = [];
  }
  return cache;
}

function write(next: Conversation[]): void {
  let list = [...next].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, KEEP_AT_MOST);
  cache = list;
  // A full store drops the oldest conversations until the rest fits.
  while (list.length > 0) {
    try {
      localStorage.setItem(CONVERSATIONS_KEY, JSON.stringify(list));
      break;
    } catch {
      list = list.slice(0, -1);
    }
  }
  window.dispatchEvent(new Event(EVENT));
}

function subscribe(onChange: () => void): () => void {
  const onStorage = (e: StorageEvent) => {
    if (e.key !== CONVERSATIONS_KEY) return;
    cache = null;
    onChange();
  };
  window.addEventListener(EVENT, onChange);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(EVENT, onChange);
    window.removeEventListener("storage", onStorage);
  };
}

/** Every conversation, most recent first. */
export function useConversations(): Conversation[] {
  return useSyncExternalStore(subscribe, read);
}

export function listConversations(): Conversation[] {
  return read();
}

export function getConversation(id: string): Conversation | undefined {
  return read().find((c) => c.id === id);
}

export function newConversationId(): string {
  return `c_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
}

/** Add a turn (creating the conversation on its first turn). */
export function appendTurn(id: string, turn: Omit<ConversationTurn, "at">): void {
  const now = new Date().toISOString();
  const list = read();
  const existing = list.find((c) => c.id === id);
  const full: ConversationTurn = { ...turn, at: now };
  if (existing) {
    if (existing.turns.some((t) => t.result.investigationId === turn.result.investigationId)) return;
    write(list.map((c) => (c.id === id ? { ...c, updatedAt: now, turns: [...c.turns, full] } : c)));
  } else {
    const title = turn.question.trim() || turn.result.interpreted.question || "New conversation";
    write([{ id, title: title.slice(0, 120), createdAt: now, updatedAt: now, turns: [full] }, ...list]);
  }
}

export function renameConversation(id: string, title: string): void {
  const t = title.trim();
  if (!t) return;
  write(read().map((c) => (c.id === id ? { ...c, title: t.slice(0, 120) } : c)));
}

export function deleteConversation(id: string): void {
  write(read().filter((c) => c.id !== id));
}

/**
 * What a fresh voice session needs to continue a conversation: the earlier questions and the
 * engine's own headline, spoken line and key figures (no visuals or evidence bodies).
 */
export function conversationSummary(conversation: Conversation | undefined): string | undefined {
  if (!conversation || conversation.turns.length === 0) return undefined;
  const lines = conversation.turns.slice(-8).map((t, i) => {
    const r = t.result;
    const figures = r.claims
      .filter((c) => c.value !== undefined)
      .slice(0, 6)
      .map((c) => `${c.text}${c.value ? ` = ${c.value}${c.unit ? ` ${c.unit}` : ""}` : ""}`)
      .join("; ");
    const issues = r.issues.filter((x) => x.severity !== "info").slice(0, 3).map((x) => x.text).join("; ");
    return [`${i + 1}. Asked: ${t.question}`, `   Answer (${r.tool}): ${r.headline}`, `   Said: ${r.spoken}`, figures ? `   Figures: ${figures}` : "", issues ? `   Issues: ${issues}` : ""].filter(Boolean).join("\n");
  });
  return `Earlier in this conversation (from VERA's engine; for context only, call the tools again for any figure you state):\n${lines.join("\n")}`;
}

/** "2 min ago", "Yesterday", "Mar 4". */
export function relativeTime(iso: string, now = Date.now()): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 45) return "Just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  if (d === 1) return "Yesterday";
  if (d < 7) return `${d} days ago`;
  return new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function isToday(iso: string, now = new Date()): boolean {
  const d = new Date(iso);
  return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
}
