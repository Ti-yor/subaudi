import type { Block, CollectionType, DocMeta } from "../contracts";
import { referenceScope, withAncestors } from "./library";

export type Passage = Pick<Block, "id" | "page" | "locator" | "text">;
export type ReadingPoint = { block?: string; page?: number };
export type LinkHit = {
  doc: string;
  name: string;
  block: string;
  page?: number;
  locator: string;
  exact: boolean;
  score: number;
  start: number;
  before: string;
  match: string;
  after: string;
};

type Book = Pick<DocMeta, "id" | "name">;
type Entry = Pick<DocMeta, "id" | "reference" | "collections" | "tags">;

// A shared parent course counts even when lecture and textbook are in sibling folders.
export function defaultSources(id: string, docs: Entry[], groups: CollectionType[]) {
  const byId = new Map(docs.map(d => [d.id, d]));
  const mine = withAncestors(byId.get(id)?.collections ?? [], groups);
  const refs = referenceScope(id, docs.filter(d => d.reference).map(d => d.id), key => byId.get(key)!, groups);
  const selected = new Set(refs);
  for (const d of docs) {
    if ([...withAncestors(d.collections, groups)].some(c => mine.has(c))) selected.add(d.id);
  }
  selected.delete(id);
  return selected;
}

// A partially indexed PDF may have gaps. Never use the array index as a page number.
export function earlier(blocks: Passage[], point: ReadingPoint) {
  const index = blocks.findIndex(b => b.id === point.block);
  const page = point.page ?? blocks[index]?.page;
  if (page !== undefined) return blocks.filter(b => b.page !== undefined && b.page < page);
  return index < 0 ? [] : blocks.slice(0, index);
}

const fold = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[\s\u200b]+/g, "");

// Return offsets in the original string, including PDF line breaks and full-width letters.
function originalRange(text: string, at: number, length: number) {
  let offset = 0, start = -1, folded = 0;
  for (const [ch] of text.matchAll(/.\p{M}*/gsu)) {
    folded += fold(ch).length;
    if (start < 0 && folded > at) start = offset;
    offset += ch.length;
    if (folded >= at + length) return { start, end: offset };
  }
}

export function rankLinks(a: LinkHit, b: LinkHit) {
  return b.score - a.score;
}

export function lookup(book: Book, blocks: Passage[], query: string): LinkHit[] {
  const key = fold(query);
  if (!key) return [];
  // Distinct Chinese bigrams or whole English words. Two shared fragments
  // and at least half of the query are required for non-literal suggestions.
  const tokens = query.normalize("NFKC").toLowerCase().match(/[\p{Script=Han}]+|[a-z0-9]+/gu) ?? [];
  const terms = [...new Set(tokens.flatMap(word => {
    if (/^[a-z0-9]/.test(word)) return word.length > 1 ? [word] : [];
    const chars = Array.from(word);
    return chars.slice(1).map((c, i) => chars[i] + c);
  }))].slice(0, 48);
  const candidates: { i: number; at: number; length: number; score: number; exact: boolean }[] = [];
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i], body = fold(b.text);
    let at = body.indexOf(key), term = key;
    const exact = at >= 0;
    let score = 2;
    if (!exact) {
      if (terms.length < 2) continue;
      const shared = terms.filter(t => body.includes(t));
      if (shared.length < 2 || shared.length * 2 < terms.length) continue;
      score = shared.length / terms.length;
      term = shared[0];
      at = body.indexOf(term);
    }
    if (/定义|称为|指的是|是指|记作|定理|证明|充分条件|必要条件/.test(body.slice(Math.max(0, at - 20), at + term.length + 20))) score += 0.25;
    candidates.push({ i, at, length: term.length, score, exact });
  }
  const hits: LinkHit[] = [];
  for (const { i, at, length, score, exact } of candidates.sort((a, b) => b.score - a.score).slice(0, 20)) {
    const b = blocks[i];
    const range = originalRange(b.text, at, length);
    if (!range) continue;
    const { start, end } = range;
    hits.push({
      doc: book.id, name: book.name, block: b.id, page: b.page, locator: b.locator,
      exact, score, start, before: b.text.slice(Math.max(0, start - 35), start), match: b.text.slice(start, end),
      after: b.text.slice(end, end + 72),
    });
  }
  return hits;
}
