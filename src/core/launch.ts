import path from "node:path";

export const FORMATS = ["md", "txt", "pdf", "docx", "pptx", "ppt"];

export function launchFiles(args: unknown[], cwd: string) {
  const files = new Set<string>();
  for (const arg of args) {
    if (typeof arg !== "string" || !arg || arg.startsWith("-") || arg.includes("\0")) continue;
    if (!FORMATS.includes(path.extname(arg).slice(1).toLowerCase())) continue;
    if (arg.includes("://") || arg.slice(2).includes(":")) continue;
    const file = path.win32.resolve(cwd, arg);
    if (/^[A-Za-z]:\\/.test(file)) files.add(file);
    if (files.size === 200) break;
  }
  return [...files];
}
