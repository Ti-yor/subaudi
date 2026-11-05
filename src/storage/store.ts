import { DatabaseSync } from "node:sqlite";
import type { AnnotationType, Doc, Explanation } from "../contracts";
import { migrations } from "./migrations";
export function searchTokens(text: string) {
  return (text.toLowerCase().match(/[a-z0-9_]+|[\p{Script=Han}]/gu) ?? []).join(
    " ",
  );
}
const NOTE_KINDS: Record<string, "note" | "explanation"> = { annotations: "note", explanations: "explanation" };
/** What a search over notes matches: the quoted source plus the reader's note / the explanation text. */
export function noteBody(kind: "note" | "explanation", value: any): { doc: string; color: string | null; body: string; created: string | null } | null {
  try {
    if (kind === "note") {
      const n = value as AnnotationType;
      return { doc: n.doc, color: n.color, body: [n.anchor.quote, n.note].filter(Boolean).join("\n"), created: n.created };
    }
    const e = value as Explanation;
    const d = e.draft;
    return {
      doc: e.root.doc,
      color: null,
      body: [d.title, e.anchor.quote, d.brief, ...d.sections.flatMap((s) => [s.title, s.body_markdown]), d.return_to_source]
        .filter(Boolean)
        .join("\n"),
      created: e.created,
    };
  } catch {
    return null; // a malformed record is simply not searchable
  }
}
export type NoteRow = { kind: "note" | "explanation"; id: string; doc: string; color: string | null; body: string; at: number };
export class Store {
  db!: DatabaseSync;
  constructor(private path: string) {}
  async init(_wasm?: string) {
    this.db = new DatabaseSync(this.path);
    this.db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;");
    const version = Number(
      (this.db.prepare("PRAGMA user_version").get() as any).user_version,
    );
    for (let i = version; i < migrations.length; i++) {
      this.db.exec("BEGIN IMMEDIATE");
      try {
        this.db.exec(migrations[i]);
        this.db.exec("PRAGMA user_version=" + (i + 1));
        this.db.exec("COMMIT");
      } catch (e) {
        this.db.exec("ROLLBACK");
        throw e;
      }
    }
    for (const d of this.all<Doc>("docs")) this.index(d);
    this.syncNotes();
  }
  /** Rebuilds the note index when it no longer matches the records (first start, crash, restore). */
  private syncNotes() {
    const count = (sql: string) => Number((this.db.prepare(sql).get() as any).n);
    const records = count("SELECT count(*) AS n FROM records WHERE kind IN ('annotations','explanations')");
    if (records === count("SELECT count(*) AS n FROM note_search")) return;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.exec("DELETE FROM note_search");
      for (const kind of Object.keys(NOTE_KINDS))
        for (const row of this.db.prepare("SELECT id,value FROM records WHERE kind=?").all(kind))
          try {
            this.indexNote(kind, String(row.id), JSON.parse(String(row.value)));
          } catch {}
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  private indexNote(kind: string, id: string, value: unknown) {
    const k = NOTE_KINDS[kind];
    if (!k) return;
    const row = noteBody(k, value);
    if (!row) return this.db.prepare("DELETE FROM note_search WHERE kind=? AND id=?").run(k, id);
    this.db
      .prepare("INSERT OR REPLACE INTO note_search(kind,id,doc,color,body,created) VALUES(?,?,?,?,?,?)")
      .run(k, id, row.doc, row.color, row.body, row.created);
  }
  put(kind: string, id: string, value: unknown) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db
        .prepare("INSERT OR REPLACE INTO records VALUES (?,?,?)")
        .run(kind, id, JSON.stringify(value));
      if (kind === "docs") this.index(value as Doc);
      this.indexNote(kind, id, value);
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  get<T>(kind: string, id: string): T | undefined {
    const row = this.db
      .prepare("SELECT value FROM records WHERE kind=? AND id=?")
      .get(kind, id);
    return row ? JSON.parse(row.value as string) : undefined;
  }
  remove(kind: string, id: string) {
    this.db.prepare("DELETE FROM records WHERE kind=? AND id=?").run(kind, id);
    if (kind === "docs")
      this.db.prepare("DELETE FROM block_search WHERE doc=?").run(id);
    if (NOTE_KINDS[kind]) this.db.prepare("DELETE FROM note_search WHERE kind=? AND id=?").run(NOTE_KINDS[kind], id);
  }
  all<T>(kind: string): T[] {
    return this.db
      .prepare("SELECT value FROM records WHERE kind=?")
      .all(kind)
      .map((r) => JSON.parse(r.value as string));
  }
  private index(d: Doc) {
    if (!d.blocks) return;
    const previous = new Map(
      this.db
        .prepare("SELECT block,body FROM block_search WHERE doc=?")
        .all(d.id)
        .map((row) => [String(row.block), String(row.body)]),
    );
    const current = new Set(d.blocks.map((b) => b.id));
    const remove = this.db.prepare(
      "DELETE FROM block_search WHERE doc=? AND block=?",
    );
    for (const id of previous.keys())
      if (!current.has(id)) remove.run(d.id, id);
    const insert = this.db.prepare(
      "INSERT INTO block_search(doc,block,body,tokens) VALUES(?,?,?,?)",
    );
    for (const b of d.blocks) {
      if (previous.get(b.id) === b.text) continue;
      if (previous.has(b.id)) remove.run(d.id, b.id);
      if (b.text) insert.run(d.id, b.id, b.text, searchTokens(b.text));
    }
  }
  search(
    query: string,
    docIds: string[],
    limit = 20,
  ): { doc: string; block: string; body: string }[] {
    if (!query.trim() || !docIds.length) return [];
    const placeholders = docIds.map(() => "?").join(",");
    const terms = searchTokens(query).split(" ").filter(Boolean).slice(0, 30);
    const exact = this.db
      .prepare(
        `SELECT doc,block,body FROM block_search WHERE doc IN (${placeholders}) AND instr(body,?)>0 LIMIT ?`,
      )
      .all(...docIds, query, limit);
    if (exact.length >= limit || !terms.length) return exact as any;
    const fuzzy = this.db
      .prepare(
        `SELECT doc,block,body FROM block_search WHERE block_search MATCH ? AND doc IN (${placeholders}) ORDER BY rank LIMIT ?`,
      )
      .all(terms.map((t) => '"' + t + '"').join(" OR "), ...docIds, limit);
    const seen = new Set(exact.map((r) => r.doc + ":" + r.block));
    return [
      ...exact,
      ...fuzzy.filter((r) => !seen.has(r.doc + ":" + r.block)),
    ].slice(0, limit) as any;
  }
  /** Case-insensitive literal search for the reader UI (no fuzzy noise). */
  find(query: string, docIds: string[], limit = 60) {
    if (!query.trim() || !docIds.length) return [];
    const placeholders = docIds.map(() => "?").join(",");
    return this.db
      .prepare(
        `SELECT doc,block,body,instr(lower(body),lower(?)) AS at FROM block_search WHERE doc IN (${placeholders}) AND instr(lower(body),lower(?))>0 LIMIT ?`,
      )
      .all(query, ...docIds, query, limit) as { doc: string; block: string; body: string; at: number }[];
  }
  /**
   * Literal, case-insensitive search over annotations and explanations. An empty query lists the
   * newest ones (used to browse e.g. every green highlight).
   */
  findNotes(
    query: string,
    opts: { docs?: string[]; kinds: ("note" | "explanation")[]; colors?: string[] },
    limit = 60,
  ): NoteRow[] {
    if (!opts.kinds.length || (opts.docs && !opts.docs.length)) return [];
    const where = ["kind IN (" + opts.kinds.map(() => "?").join(",") + ")"],
      args: (string | number)[] = [...opts.kinds];
    if (opts.docs) {
      where.push("doc IN (" + opts.docs.map(() => "?").join(",") + ")");
      args.push(...opts.docs);
    }
    if (opts.colors?.length) {
      // Explanations have no colour; a colour filter narrows annotations only.
      where.push("(kind='explanation' OR color IN (" + opts.colors.map(() => "?").join(",") + "))");
      args.push(...opts.colors);
    }
    const q = query.trim();
    if (q) {
      where.push("instr(lower(body),lower(?))>0");
      args.push(q);
    }
    return this.db
      .prepare(
        `SELECT kind,id,doc,color,body,${q ? "instr(lower(body),lower(?))" : "0"} AS at FROM note_search WHERE ${where.join(" AND ")} ORDER BY created DESC LIMIT ?`,
      )
      .all(...(q ? [q] : []), ...args, limit) as NoteRow[];
  }
  close() {
    this.db.close();
  }
}
