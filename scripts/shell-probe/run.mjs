import { readFile, writeFile, copyFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import electron from "electron";
import { PDFDocument } from "pdf-lib";
import path from "node:path";
const cwd = path.resolve("test-results/shell-probe");
for (const name of ["pdf.min.mjs","pdf.worker.min.mjs"])
  await copyFile("node_modules/pdfjs-dist/build/"+name, cwd+"/web/"+name);
const sample = await PDFDocument.create();
for (let i = 1; i <= 100; i++) {
  const page = sample.addPage([600, 800]);
  page.drawText("Subaudi textbook page " + i, {x: 40,y:730});
}
const scan = process.argv.includes("--scan");
const data = scan ? (await readFile("fixtures/数字与扫描混合.pdf")).toString("base64") :
  Buffer.from(await sample.save()).toString("base64");
await writeFile(cwd+"/web/index.html", `<!doctype html><meta charset="UTF-8"><style>#layer{position:absolute;inset:0;--scale-factor:1.5;--total-scale-factor:1.5;--scale-round-x:1px;--scale-round-y:1px}#layer span{position:absolute}</style><canvas></canvas><div id="layer"></div>
<script type="module">
const send = msg => window.chrome?.webview ? window.chrome.webview.postMessage(msg) : console.log("probe:"+msg);
try {
  const pdfjs = await import("./pdf.min.mjs");
  pdfjs.GlobalWorkerOptions.workerSrc = new URL("./pdf.worker.min.mjs",location.href).href;
  const doc = await pdfjs.getDocument({data: Uint8Array.from(atob("${data}"),c=>c.charCodeAt(0))}).promise;
  const page = await doc.getPage(1), canvas = document.querySelector("canvas");
  const viewport = page.getViewport({scale:1.5});
  canvas.width = viewport.width; canvas.height = viewport.height;
  await page.render({canvas,viewport}).promise;
  const text = await page.getTextContent();
  if (text.items.length) {
    const layer = document.getElementById("layer");
    await new pdfjs.TextLayer({textContentSource:text,container:layer,viewport}).render();
    const span = layer.querySelector("span");
    const range = document.createRange();
    range.selectNodeContents(span);
    getSelection().addRange(range);
    CSS.highlights.set("match", new Highlight(range));
    if (!getSelection().toString().includes("Subaudi") || !range.getBoundingClientRect().height)
      throw Error("Missing text layer");
  }
  send("ready "+canvas.width+"x"+canvas.height+" items="+text.items.length);
} catch(e) {send("failed "+e);}
</script>`);
await writeFile(cwd+"/host.cjs", `
const {app, BrowserWindow} = require("electron");
app.setPath("userData", __dirname + "/electron-profile");
app.whenReady().then(() => {
 const win = new BrowserWindow({width:980,height:800});
 win.webContents.on("console-message",details=>{
   if (!details.message.startsWith("probe:")) return;
   console.log(details.message.slice(6));
   setTimeout(()=>{
     console.log(Math.floor(app.getAppMetrics().reduce((s,p)=>s+p.memory.workingSetSize,0)/1024));
     app.quit();
   },1500);
 });
 win.loadFile(__dirname+"/web/index.html");
});`);
for (let run=0;run<4;run++) for(const kind of (run%2 ? ["wv","electron"] : ["electron","wv"])) {
 const start=performance.now();
 const child = kind==="wv" ? spawn(cwd+"/probe.exe",[],{cwd,timeout:15000}) :
   spawn(electron,[cwd+"/host.cjs"],{cwd,timeout:15000});
 child.stderr.pipe(process.stderr);
 let ms, output="";
 child.stdout.on("data", chunk=>{
   output+=chunk;
   if (!ms && output.includes("ready")) ms=Math.round(performance.now()-start);
 });
 const code = await new Promise(resolve=>child.once("exit",resolve));
 console.log({run,kind,ms,result:output.trim()});
 if(code!==0 || !ms) throw Error("probe failed "+code);
}
