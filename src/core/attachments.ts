import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, link, unlink, stat } from "node:fs/promises";

// Legacy IDs hash JSON.stringify(Buffer), including its decimal byte array.
// Keep old IDs stable while bounding memory independently of the file size.
export async function inspectFile(file: string, limit: number) {
  if ((await stat(file)).size > limit) throw Error("文件过大");
  const digest = createHash("sha256").update('{"type":"Buffer","data":[');
  let header = Buffer.alloc(0), size = 0;
  for await (const chunk of createReadStream(file)) {
    if (size + chunk.length > limit) throw Error("文件过大");
    if (header.length < 1024) header = Buffer.concat([header, chunk.subarray(0, 1024 - header.length)]);
    if (size) digest.update(",");
    digest.update(Uint8Array.prototype.join.call(chunk, ","));
    size += chunk.length;
  }
  return { id: digest.update("]}").digest("hex"), header };
}

export async function restoreAttachment(source: string, target: string, id: string, limit: number) {
  const tmp = target + "." + randomUUID() + ".tmp";
  if ((await stat(source)).size > limit) throw Error("附件过大");
  try {
    await copyFile(source, tmp);
    const checked = await inspectFile(tmp, limit);
    if (checked.id !== id) throw Error("附件校验失败");
    await link(tmp, target);
  } finally {
    await unlink(tmp).catch(() => {});
  }
}
