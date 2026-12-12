import { open } from "node:fs/promises";

export const PDF_CHUNK_LIMIT = 2 * 1024 * 1024;
export async function readPdfChunk(file: string, start: number, length: number) {
  if (!Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(length) ||
      length < 1 || length > PDF_CHUNK_LIMIT) throw Error("PDF 读取范围无效");
  const handle = await open(file, "r");
  try {
    const { size } = await handle.stat();
    if (start >= size) throw Error("PDF 页数据超出文件范围");
    const data = new Uint8Array(Math.min(length, size - start));
    let offset = 0;
    while (offset < data.length) {
      const { bytesRead } = await handle.read(data, offset, data.length - offset, start + offset);
      if (!bytesRead) throw Error("PDF 在读取过程中发生变化");
      offset += bytesRead;
    }
    return { size, data };
  } finally { await handle.close(); }
}
