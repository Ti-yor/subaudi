import { z } from "zod";

const fraction = z.number().min(0).max(1);
const timestamp = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const page = z.number().int().positive().max(10000000);
const position = z.object({
  at: timestamp, page: page.optional(), fraction: fraction.optional(), progress: fraction.optional(),
  fit: z.enum(["width", "page", "manual"]).optional(), scale: z.number().min(0.25).max(5).optional(),
  block: z.string().max(500).optional(), offset: fraction.optional(), top: z.number().finite().nonnegative().optional(),
});
const marks = z.object({ at: timestamp, pages: z.array(page).max(100000) });
const record = z.record(z.unknown());

export function mergeReading(local: Record<string, unknown>, incoming: unknown, ids: Set<string>) {
  const source = record.safeParse(incoming).data ?? {};
  const result = { ...local };
  for (const [key, schema] of [["positions", position], ["bookmarks", marks]] as const) {
    const entries = { ...record.safeParse(local[key]).data };
    for (const [id, item] of Object.entries(record.safeParse(source[key]).data ?? {})) {
      if (!ids.has(id)) continue;
      const next = schema.safeParse(item).data;
      const current = schema.safeParse(entries[id]).data;
      if (next && (!current || next.at > current.at)) entries[id] = next;
    }
    result[key] = entries;
  }
  return result;
}
