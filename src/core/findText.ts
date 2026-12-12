// DOM Range uses UTF-16 offsets, including after surrogate pairs.
export type Passage = { id: string; page?: number; text: string };
export function findText(passages: Passage[], query: string) {
  const groups: { id: string; page?: number; first: number; starts: number[] }[] = [];
  let count = 0;
  if (query) {
    const literal = new RegExp(query.replace(/[.*+?^{}$()|[\]\\]/g, "\\$&"), "giu");
    for (const { id, page, text } of passages) {
      const starts: number[] = [];
      let match;
      while ((match = literal.exec(text))) starts.push(match.index);
      if (starts.length) groups.push({ id, page, first: count, starts });
      count += starts.length;
    }
  }
  return {
    count,
    at(index: number) {
      if (!count) return null;
      const i = ((index % count) + count) % count;
      let lo = 0, hi = groups.length - 1;
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        if (groups[mid].first <= i) lo = mid;
        else hi = mid - 1;
      }
      const g = groups[lo];
      return { id: g.id, page: g.page, start: g.starts[i - g.first], index: i };
    },
    indexOf(id: string, start: number) {
      const g = groups.find(group => group.id === id);
      const offset = g?.starts.indexOf(start) ?? -1;
      return g && offset >= 0 ? g.first + offset : 0;
    },
  };
}
