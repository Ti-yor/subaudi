// Long-lived reading positions, one per document.
//
// Kept twice: in localStorage (written immediately, survives a crash) and in the
// session record of the database (survives a reinstall / profile reset and goes
// into backups). On start-up the newer of the two wins, per document.

export type Position = {
  /** PDF: 1-based page and how far down that page the top of the view is (0–1). */
  page?: number;
  fraction?: number;
  /** PDF zoom for this document. */
  fit?: "width" | "page" | "manual";
  scale?: number;
  /** Reflowed text: block at the top of the view and how far into it (0–1). */
  block?: string;
  offset?: number;
  /** Pixel fallback when the block is gone (document re-imported). */
  top?: number;
  /** 0–1 share of the document scrolled past, for the library list. */
  progress?: number;
  at: number;
};

const KEY = "reading-positions";
const LIMIT = 400;
const api = () => window.subaudi;

let positions: Record<string, Position> = read();
let session: Record<string, unknown> = {};
type Marks = { at: number; pages: number[] };
let bookmarks: Record<string, Marks> = {};
export const getBookmarks = (id: string) => bookmarks[id]?.pages ?? [];
export function saveBookmarks(id: string, pages: number[]) {
  bookmarks[id] = { pages, at: Date.now() };
  localStorage.setItem("pdf-bookmarks-" + id, JSON.stringify(bookmarks[id]));
  schedule();
}
let ready = false;
let timer: ReturnType<typeof setTimeout> | undefined;
let localTimer: ReturnType<typeof setTimeout> | undefined;

function read(): Record<string, Position> {
  try {
    const value = JSON.parse(localStorage.getItem(KEY) || "{}");
    return value && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}
const valid = (p: unknown): p is Position => !!p && typeof p === "object" && typeof (p as Position).at === "number";

/** Call once with the session loaded from the main process. */
export function initSession(saved: Record<string, unknown>) {
  session = { ...saved };
  delete session.positions;
  delete session.bookmarks;
  for (const [id, marks] of Object.entries((saved.bookmarks ?? {}) as Record<string, Marks>)) {
    if (!bookmarks[id] || marks.at > bookmarks[id].at) bookmarks[id] = marks;
  }
  delete session.scrolls;
  const stored = (saved.positions ?? {}) as Record<string, unknown>;
  for (const [id, p] of Object.entries(stored))
    if (valid(p) && (!positions[id] || positions[id].at < p.at)) positions[id] = p;
  // Older builds kept only a pixel offset (text) or a page number (PDF).
  const scrolls = (saved.scrolls ?? {}) as Record<string, number>;
  for (const [key, top] of Object.entries(scrolls)) {
    const id = key.replace(/^doc:/, "");
    if (!positions[id] && typeof top === "number") positions[id] = { top, at: 0 };
  }
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i) ?? "";
    if (key.startsWith("pdf-bookmarks-")) {
      const id = key.slice("pdf-bookmarks-".length);
      try {
        const raw = JSON.parse(localStorage.getItem(key) || "[]");
        const marks = Array.isArray(raw) ? { pages: raw, at: 0 } : raw;
        if (Array.isArray(marks.pages) && (!bookmarks[id] || bookmarks[id].at < marks.at)) bookmarks[id] = marks;
      } catch {}
    }
    if (!key.startsWith("pdf-page-")) continue;
    const id = key.slice(9),
      page = Number(localStorage.getItem(key));
    if (!positions[id] && page > 0) positions[id] = { page, fraction: 0, at: 0 };
  }
  ready = true;
  writeLocal();
}

export function getPosition(id: string): Position | undefined {
  return positions[id];
}

/* Subscribers (the library list) hear about changes at most about once a second. */
const listeners = new Set<() => void>();
let notifyTimer: ReturnType<typeof setTimeout> | undefined;
let version = 0;
export function subscribePositions(fn: () => void) {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}
export const positionsVersion = () => version;
function notify() {
  if (notifyTimer) return;
  notifyTimer = setTimeout(() => {
    notifyTimer = undefined;
    version++;
    listeners.forEach((fn) => fn());
  }, 1000);
}

export function setPosition(id: string, patch: Partial<Omit<Position, "at">>) {
  positions[id] = { ...positions[id], ...patch, at: Date.now() };
  notify();
  clearTimeout(localTimer);
  localTimer = setTimeout(writeLocal, 250);
  schedule();
}

export function forgetPosition(id: string) {
  delete positions[id];
  delete bookmarks[id];
  localStorage.removeItem("pdf-bookmarks-" + id);
  writeLocal();
  schedule();
}

/** Merges other session fields (open document, explanation…) and saves soon. */
export function patchSession(patch: Record<string, unknown>) {
  Object.assign(session, patch);
  schedule();
}

function prune() {
  const ids = Object.keys(positions);
  if (ids.length <= LIMIT) return;
  ids.sort((a, b) => positions[b].at - positions[a].at);
  for (const id of ids.slice(LIMIT)) delete positions[id];
}
function writeLocal() {
  prune();
  try {
    localStorage.setItem(KEY, JSON.stringify(positions));
  } catch {}
}
function schedule() {
  if (!ready) return;
  clearTimeout(timer);
  timer = setTimeout(flush, 800);
}
export function flush() {
  void persistReading().catch(() => {});
}
export async function persistReading() {
  if (!ready) return;
  clearTimeout(timer);
  clearTimeout(localTimer);
  writeLocal();
  await api().session({ ...session, positions, bookmarks });
}

addEventListener("beforeunload", flush);
document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && flush());
