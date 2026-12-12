import { PDFDataRangeTransport } from "pdfjs-dist";

const chunkSize = 512 * 1024;
const read = (id: string, start: number, length: number) => window.subaudi.pdf(id, start, length);

// PDF.js can combine consecutive chunks into a single request. Bound each IPC reply.
class LocalPdf extends PDFDataRangeTransport {
  private stopped = false;
  constructor(private id: string, size: number, initial: Uint8Array, private fail: (error: unknown) => void) {
    super(size, initial, true);
  }
  override abort() { this.stopped = true; }
  override requestDataRange(begin: number, end: number) {
    void this.load(begin, end).catch(error => {
      if (this.stopped) return;
      this.stopped = true;
      this.fail(error);
    });
  }
  private async load(begin: number, end: number) {
    if (begin < 0 || end > this.length || end <= begin) throw Error("PDF 请求范围无效");
    const joined = end - begin > chunkSize ? new Uint8Array(end - begin) : null;
    for (let pos = begin; pos < end; pos += chunkSize) {
      const length = Math.min(end - pos, chunkSize);
      const part = await read(this.id, pos, length);
      if (this.stopped) return;
      if (part.size !== this.length || part.data.length !== length) throw Error("PDF 文件已改变，请重新打开");
      if (!joined) return this.onDataRange(begin, part.data);
      joined.set(part.data, pos - begin);
    }
    this.onDataRange(begin, joined!);
  }
}

export async function pdfSource(id: string, fail: (error: unknown) => void) {
  const { size, data } = await read(id, 0, chunkSize);
  if (data.length === size) return { data };
  return {
    range: new LocalPdf(id, size, data, fail),
    rangeChunkSize: chunkSize,
    disableAutoFetch: true,
    disableStream: true,
  };
}
