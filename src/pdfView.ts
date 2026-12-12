export function pageRotation(native: number, user: number) {
  return (native + user + 360) % 360;
}

export function pageNumber(input: string, count: number) {
  const n = Number(input);
  return /^\d+$/.test(input.trim()) && Number.isSafeInteger(n) && n >= 1 && n <= count ? n : null;
}

export function fitScale(fit: string, scale: number, size: { width: number; height: number }, base: number[]) {
  if (fit === "manual") return scale;
  const width = Math.max(100, size.width - 48) / base[0];
  return Math.min(width, fit === "page" ? Math.max(100, size.height - 48) / base[1] : 3);
}
