import { PDFDocument, PDFName, PDFHexString } from "pdf-lib";
import type { AnnotationType } from "../contracts";
const colors = {
  yellow: [1, 0.82, 0.1],
  green: [0.3, 0.8, 0.4],
  blue: [0.3, 0.65, 1],
  pink: [1, 0.4, 0.65],
};
export async function annotatedPdf(bytes: Uint8Array, notes: AnnotationType[]) {
  const pdf = await PDFDocument.load(bytes);
  const box = (pageIndex: number) => {
    const page = pdf.getPage(pageIndex),
      crop = page.getCropBox(),
      media = page.getMediaBox();
    const x0 = Math.max(crop.x, media.x),
      y0 = Math.max(crop.y, media.y);
    return {
      page,
      x0,
      y0,
      w: Math.min(crop.x + crop.width, media.x + media.width) - x0,
      h: Math.min(crop.y + crop.height, media.y + media.height) - y0,
    };
  };
  for (const note of notes) {
    const region = note.anchor.region;
    if (region) {
      // A framed figure/formula becomes a rectangle (Square) annotation in the reader's colour.
      if (region.page >= pdf.getPageCount()) continue; // stale record: skip it, keep the rest
      const { page, x0, y0, w, h } = box(region.page);
      const [l, t, r, b] = region.rect;
      const annotation = pdf.context.obj({
        Type: "Annot",
        Subtype: "Square",
        Rect: [x0 + l * w, y0 + (1 - b) * h, x0 + r * w, y0 + (1 - t) * h],
        C: colors[note.color],
        CA: 0.9,
        BS: { W: 1.5 },
        F: 4,
        T: PDFHexString.fromText("Subaudi"),
        Contents: PDFHexString.fromText(note.note || note.anchor.quote),
        NM: PDFHexString.fromText(note.id + ":region"),
      });
      page.node.addAnnot(pdf.context.register(annotation));
      continue;
    }
    for (const segment of note.anchor.segments ?? []) {
      if (segment.pageIndex === undefined || !segment.rects?.length) continue;
      if (segment.pageIndex >= pdf.getPageCount()) continue;
      const { page, x0, y0, w, h } = box(segment.pageIndex);
      const rects = segment.rects.map(([l, t, r, b]) => [
        x0 + l * w,
        y0 + (1 - b) * h,
        x0 + r * w,
        y0 + (1 - t) * h,
      ]);
      const xs = rects.flatMap((r) => [r[0], r[2]]),
        ys = rects.flatMap((r) => [r[1], r[3]]);
      const annotation = pdf.context.obj({
        Type: "Annot",
        Subtype: "Highlight",
        Rect: [
          Math.min(...xs),
          Math.min(...ys),
          Math.max(...xs),
          Math.max(...ys),
        ],
        QuadPoints: rects.flatMap(([l, b, r, t]) => [l, t, r, t, l, b, r, b]),
        C: colors[note.color],
        CA: 0.35,
        F: 4,
        T: PDFHexString.fromText("Subaudi"),
        Contents: PDFHexString.fromText(note.note || segment.quote),
        NM: PDFHexString.fromText(note.id + ":" + segment.pageIndex),
      });
      page.node.addAnnot(pdf.context.register(annotation));
    }
  }
  return pdf.save();
}
