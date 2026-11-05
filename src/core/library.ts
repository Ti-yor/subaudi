// Collections (课程/书架) and tags: pure helpers shared by the main process and the tests.
import type { CollectionType, Shelf } from "../contracts";

/** The collection and everything filed under it. */
export function subtree(id: string, all: CollectionType[]) {
  const out = new Set([id]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const c of all)
      if (c.parent && out.has(c.parent) && !out.has(c.id)) {
        out.add(c.id);
        grew = true;
      }
  }
  return out;
}

/** The given collections plus their parents ("第一章" also counts as its course). */
export function withAncestors(ids: string[], all: CollectionType[]) {
  const byId = new Map(all.map((c) => [c.id, c]));
  const out = new Set<string>();
  for (const start of ids) {
    let id: string | null = start;
    for (let depth = 0; id && byId.has(id) && !out.has(id) && depth < 50; depth++) {
      out.add(id);
      id = byId.get(id)!.parent;
    }
  }
  return out;
}

/** Would making `parent` the parent of `id` create a loop? */
export function wouldCycle(id: string, parent: string | null, all: CollectionType[]) {
  return !!parent && subtree(id, all).has(parent);
}

/**
 * Reference material that may be used for one document's explanations. A reference filed in a
 * collection serves only documents in that collection or below it. An unfiled reference, or a
 * document that is not filed anywhere, keeps the earlier behaviour: every reference applies.
 */
export function referenceScope(doc: string, references: string[], shelf: (id: string) => Shelf, all: CollectionType[]) {
  const mine = withAncestors(shelf(doc).collections, all);
  if (!mine.size) return references;
  const known = new Set(all.map((c) => c.id));
  return references.filter((r) => {
    const theirs = shelf(r).collections.filter((c) => known.has(c));
    return !theirs.length || theirs.some((c) => mine.has(c));
  });
}

/** Trimmed, de-duplicated, without a leading '#'. */
export const cleanTags = (tags: string[]) =>
  [
    ...new Set(
      tags
        .map((t) => t.trim().replace(/^#+/, "").replace(/\s+/g, " ").slice(0, 40))
        .filter(Boolean),
    ),
  ].slice(0, 30);
