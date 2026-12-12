import { _electron as electron } from "playwright-core";
import { PDFDocument } from "pdf-lib";
import { mkdir, writeFile, stat } from "node:fs/promises";
import path from "node:path";
const root = path.resolve("test-results", "bench-" + Date.now());
await mkdir(root, { recursive: true });
const file = path.join(root, "bench.pdf");
const pdf = await PDFDocument.create();
pdf.setCreationDate(new Date(0));
pdf.setModificationDate(new Date(0));
for (let i = 1; i <= 100; i++)
  pdf.addPage([600,800]).drawText("Reading sample " + i, {x:60,y:650});
// Unreferenced stream isolates the cost of copying a large file from drawing complex pages.
pdf.context.register(pdf.context.stream(new Uint8Array(64 * 1024 * 1024)));
await writeFile(file, await pdf.save({ useObjectStreams: false }));
console.log("bytes", (await stat(file)).size);
for (let run = 0; run < 4; run++) {
  const start = performance.now();
  const app = await electron.launch({
    executablePath: path.resolve("release/reader/win-unpacked/Subaudi.exe"),
    args: ["--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", "--disable-features=CalculateNativeWinOcclusion", "--user-data-dir=" + path.join(root,"profile")],
  });
  try {
    const page = await app.firstWindow();
    await app.evaluate(({BrowserWindow}) => { const win = BrowserWindow.getAllWindows()[0]; win.show(); win.focus(); });
    await page.bringToFront();
    page.on("pageerror",e => console.log(e.message));
    page.on("crash",() => console.log("renderer crashed"));
    await app.evaluate(({app}) => {
      globalThis.samples = [];
      globalThis.interval = setInterval(() => {
        const processes = app.getAppMetrics();
        globalThis.samples.push(Math.round(processes.reduce((s,p) => s + p.memory.workingSetSize,0)/1024));
      }, 50);
    });
    if (!run) {
      await page.waitForSelector(".welcome");
      console.log("welcomeMs", Math.round(performance.now() - start));
      await app.evaluate(({dialog},file) => { dialog.showOpenDialog = async () => ({ canceled:false, filePaths:[file] }); },file);
      await page.keyboard.press("Control+o");
    }
    await page.waitForSelector(".pdf-page canvas", {timeout:15000}).catch(async e => {
      console.log(await page.evaluate(() => [document.visibilityState,innerWidth, innerHeight,document.querySelector(".pdf-scroll")?.getBoundingClientRect().toJSON(),document.querySelector(".pdf-page")?.outerHTML.slice(0,300),document.querySelectorAll("canvas").length]), await app.evaluate(() => globalThis.samples.slice(-8)));
      throw e;
    });
    const ms = Math.round(performance.now() - start);
    await page.waitForTimeout(2400);
    const memory = await app.evaluate(() => {
      clearInterval(globalThis.interval);
      return { maxMiB: Math.max(...globalThis.samples), endMiB: globalThis.samples.at(-1) };
    });
    console.log({run, ms, ...memory});
  } finally { await app.close(); }
}
