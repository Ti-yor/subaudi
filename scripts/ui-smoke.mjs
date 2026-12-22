import { _electron as electron } from "playwright-core";
import path from "node:path";
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { PDFDocument } from "pdf-lib";
// UI smoke test: imports every fixture, walks select → ask → settings → explain → highlight →
// overview → search → PDF → slides → themes → cards, screenshots each step, fails on any page error.
// The model API is stubbed inside the main process, so no key or tokens are needed.
const out = path.resolve(process.argv[2] || "test-results/ui");
mkdirSync(out, { recursive: true });
const profile = path.resolve("test-results/ui-profile-" + Date.now());
const app = await electron.launch({
  executablePath: (await import("electron")).default,
  args: [".", "--user-data-dir=" + profile, "--lang=zh-CN", ...(process.platform === "linux" ? ["--no-sandbox"] : [])],
  env: { ...process.env, ELECTRON_DISABLE_GPU: "1" },
});
await app.evaluate(({ safeStorage }) => safeStorage.setUsePlainTextEncryption?.(true));
const errors = [];
const page = await app.firstWindow();
page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
page.on("console", (m) => m.type() === "error" && errors.push("console: " + m.text()));
await page.setViewportSize({ width: 1440, height: 900 }).catch(() => {});
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900));
const shot = async (name) => { await page.waitForTimeout(450); writeFileSync(path.join(out, name + ".png"), await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG())); console.log("shot", name); };
await page.waitForSelector(".welcome");
await shot("01-welcome");
const fixture = readFileSync("evals/fixture-explanation.json", "utf8");
const overview = JSON.stringify({ kind: "content_overview", scope: "", central_question: "连续和可导是同一回事吗？", route: [{ block_ids: ["b0"], role: "先给出连续的直观含义" }, { block_ids: ["b1"], role: "用 |x| 说明连续不保证可导" }], outcomes: [], essential_prerequisites: [{ term: "极限", reason: "", entry: "x 越来越接近某个数时，函数值接近什么。" }], likely_obstacles: [{ block_id: "b1", question: "为什么 |x| 在 0 处没有导数？", priority: "blocking" }], unknowns: [] });
await app.evaluate(async ({ }, { fixture, overview }) => {
  globalThis.fetch = async (url, init) => {
    await new Promise((r) => setTimeout(r, 700));
    const body = String(init?.body ?? "");
    const content = body.includes("max_prerequisites") ? overview : body.includes("ping") ? '{"ok":true}' : fixture;
    return new Response(JSON.stringify({ model: "deepseek-flash", choices: [{ finish_reason: "stop", message: { content } }], usage: { prompt_tokens: 1800, completion_tokens: 900, total_tokens: 2700 } }), { headers: { "content-type": "application/json" } });
  };
}, { fixture, overview });
const importFile = async (f) => {
  await app.evaluate(({ dialog }, p) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] }); }, path.resolve("fixtures", f));
  await page.keyboard.press("Control+O");
  await page.waitForTimeout(900);
};
for (const f of ["数字与扫描混合.pdf", "幻灯片示例.pptx", "重排示例.docx", "中文.txt", "入门教材.md"]) await importFile(f);
await page.waitForSelector(".text-column");
await page.locator(".toast").first().waitFor({ state: "hidden", timeout: 9000 });
await shot("02-reader-md");
// Local comparison works before AI is configured. The current paragraph is excluded.
const selectTerm = async (block, word) => page.evaluate(({ block, word }) => {
  const el = document.querySelector(`.text-column [data-block="${block}"]`);
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const at = node.textContent.indexOf(word);
    if (at < 0) continue;
    getSelection().setBaseAndExtent(node, at, node, at + word.length);
    document.querySelector(".reader").dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    return;
  }
  throw Error("Missing fixture term " + word);
}, { block, word });
await selectTerm("b2", "独立");
await page.click(".selbar button:has-text('查出处')");
const linked = page.locator(".linked-panel");
await linked.locator(".linked-hit").filter({ hasText: "显然" }).waitFor();
if (await linked.locator(".linked-hit").count() !== 1) throw Error("Unexpected current paragraph or unrelated source");
await linked.locator("summary").click();
await linked.getByLabel("重排示例.docx").check();
await linked.locator("summary").click();
const bookHit = linked.locator(".linked-hit").filter({ hasText: "充分条件" });
await bookHit.waitFor();
await shot("02-linked-reading");
await bookHit.click();
await linked.locator(".linked-text mark").getByText("独立", { exact: true }).waitFor();
if (!await page.locator(".text-column").getByText(/请检查独立条件/).isVisible()) throw Error("Preview left the reader");
await linked.getByText("← 返回", { exact: false }).click();
await linked.locator(".linked-hit").filter({ hasText: "显然" }).click();
await linked.locator(".linked-text").waitFor();
if (!await linked.getByText("下一段").isDisabled()) throw Error("Prior context includes the current paragraph");
await selectTerm("b2", "二阶矩");
await linked.getByText("未找到").first().waitFor();
if (await linked.getByLabel("查出处").inputValue() !== "二阶矩") throw Error("Selection did not update");
await linked.getByTitle("关闭联动阅读").click();
await page.waitForSelector(".linked-panel", { state: "detached" });
// select a sentence in the paragraph used by the explanation fixture
const box = await page.evaluate(() => {
  const el = [...document.querySelectorAll(".text-column [data-block] p, .text-column [data-block]")].find((e) => e.textContent?.includes("连续，但不可导"));
  const node = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode();
  const r = document.createRange(); r.setStart(node, 0); r.setEnd(node, Math.min(node.textContent.length, 24));
  getSelection().removeAllRanges(); getSelection().addRange(r);
  const b = r.getBoundingClientRect(); return { x: b.right - 2, y: b.top + b.height / 2 };
});
// selection set programmatically
await page.evaluate(() => { const el = document.querySelector(".reader"); el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true })); });
await page.waitForSelector(".selbar");
await shot("03-selection-bar");
await page.click(".selbar button:has-text('提问')");
await page.waitForSelector(".composer");
await page.fill(".composer textarea", "为什么连续还不能求导？");
await shot("04-ask-composer-nokey");
await page.click(".composer .btn.primary");
await page.waitForSelector(".callout");
await shot("05-needs-settings");
await page.click(".callout .btn:has-text('打开设置')");
await page.waitForSelector(".settings");
await page.fill(".key-row input", "sk-test-0123456789abcdef");
await page.click(".key-row .btn");
await page.waitForSelector(".status-pill.ok", { timeout: 15000 }).catch(() => {});
await page.fill(".settings textarea", "大一学生，学过高中数学，刚开始学微积分。");
await shot("06-settings-ai");
await page.click(".pane-foot .btn.primary");
await page.waitForTimeout(600);
await page.click(".settings nav button:has-text('阅读')");
await shot("07-settings-reading");
await page.keyboard.press("Escape");
await page.waitForTimeout(300);
await page.click(".composer .btn.primary");
await page.waitForSelector(".working");
await shot("08-explaining");
await page.waitForSelector(".note-title", { timeout: 20000 });
await page.locator(".toast").first().waitFor({ state: "hidden", timeout: 6000 });
await shot("09-explanation");
for (const theme of ["dark", "sepia", "light"]) {
  await page.evaluate(t => document.documentElement.dataset.theme = t, theme);
  if (theme !== "light") await shot("09-explanation-" + theme);
}
await page.evaluate(() => document.querySelectorAll(".margin details").forEach((d) => (d.open = true)));
await page.evaluate(() => document.querySelector(".margin-body").scrollTo(0, 99999));
await shot("10-explanation-sources");
// highlight
await page.evaluate(() => {
  const els = [...document.querySelectorAll(".text-column [data-block]")].filter((e) => (e.textContent || "").length > 30);
  const el = els[1] || els[0];
  const node = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode();
  const r = document.createRange(); r.setStart(node, 2); r.setEnd(node, Math.min(node.textContent.length, 20));
  getSelection().removeAllRanges(); getSelection().addRange(r);
  document.querySelector(".reader").dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
});
await page.waitForSelector(".selbar");
await page.click(".selbar .swatch >> nth=1");
await page.waitForTimeout(500);
await page.locator(".reader-sections").getByText("记录", {exact:true}).click();
await page.waitForSelector(".record-entry");
const recordCount = await page.locator(".record-entry").count();
if (recordCount < 2) throw Error("expected both highlight and explanation");
await page.locator(".side-tabs button").nth(1).click();
if (await page.locator(".record-entry").count() !== 1) throw Error("wrong highlight count");
await page.locator(".side-query input").fill("no-such-record");
await page.waitForSelector(".side-list .empty-side");
await page.locator(".side-query input").fill("");
await page.locator(".side-tabs button").first().click();
await shot("11-highlight-sidebar");
await page.locator(".side-tabs button").last().click();
await page.locator(".note-row").first().click();
await page.waitForSelector(".block.located");
await page.setViewportSize({width: 960, height: 650});
await shot("11b-narrow");
if (await page.evaluate(() => {
  const mark = document.querySelector(".has-exp");
  return !mark || mark.getBoundingClientRect().left < mark.closest(".scroll").getBoundingClientRect().left;
})) throw Error("explanation indicator clipped");
if (await page.evaluate(() => Array.from(document.querySelectorAll(".search-trigger span, .tab-switch button")).some(el => {
  const text = Array.from(el.childNodes).find(n => n.nodeType === Node.TEXT_NODE && n.textContent.trim());
  const range = document.createRange();
  range.selectNodeContents(text);
  return range.getClientRects().length > 1;
}))) throw Error("titlebar action wrapped");
if (await page.evaluate(() => [".reader-bar",".side-tabs",".titlebar",".sidebar"].some(selector => {
  const el = document.querySelector(selector);
  return el.scrollWidth > el.clientWidth + 1;
}))) throw Error("narrow reader overflow");
await page.setViewportSize({width: 1440, height: 900});
// overview
await page.click(".reader-bar .btn:has-text('导读')");
await page.waitForSelector(".overview-route", { timeout: 15000 });
await shot("12-overview");
// palette
await page.keyboard.press("Control+K");
await page.waitForSelector(".palette");
await page.keyboard.type("连续");
await page.waitForTimeout(600);
await shot("13-palette");
await page.keyboard.press("Escape");
// pdf
await page.locator(".reader-sections").getByText("资料库", {exact:true}).click();
await page.locator(".side-query input").fill("数字与扫描");
if (await page.locator(".doc-row").count() !== 1) throw Error("wrong filename filter");
await page.locator(".side-query input").fill("");
await page.click(".doc-row:has-text('数字与扫描混合')");
await page.waitForSelector(".pdf-page canvas", { timeout: 20000 });
await page.waitForTimeout(1500);
await shot("14-pdf");
await page.locator(".reader-sections").getByText("导航", {exact:true}).click();
await page.getByText("书签", {exact:true}).click();
await page.locator(".add-mark").click();
await page.waitForSelector(".bookmark-row");
await shot("14b-bookmarks");
await page.locator(".reader-sections").getByText("资料库", {exact:true}).click();
await page.click(".reader-bar .icon-btn[title='更多']");
await shot("15-pdf-menu");
await page.keyboard.press("Escape");
// pptx
await page.click(".doc-row:has-text('幻灯片示例')");
await page.waitForSelector(".slide-mark", { timeout: 10000 }).catch(() => {});
await page.locator(".reader-sections").getByText("导航", {exact:true}).click();
await page.waitForSelector(".sidebar .outline");
await shot("16-pptx-outline");
await page.locator(".reader-sections").getByText("资料库", {exact:true}).click();
// themes
await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
await page.click(".doc-row:has-text('入门教材')");
await page.waitForTimeout(700);
await shot("17-dark");
await page.evaluate(() => { document.documentElement.dataset.theme = "sepia"; });
await shot("18-sepia");
// A jump into another PDF must survive the initial load and sidebar resize.
const sample = await PDFDocument.create();
for (const line of ["First", "Second", "Third"]) sample.addPage().drawText("Example " + line, { x: 40, y: 700 });
const comparison = path.join(profile, "comparison.pdf");
writeFileSync(comparison, await sample.save());
await importFile(comparison);
await page.waitForFunction(async () => {
  const api = window.subaudi;
  const doc = (await api.state()).docs.find(d => d.name === "comparison.pdf");
  return doc && (await api.linkedBlocks(doc.id)).some(b => b.page === 2 && b.text.includes("Third"));
});
await page.click(".doc-row:has-text('幻灯片示例')");
await page.waitForSelector(".slide-mark");
await page.keyboard.press("Control+K");
await page.locator(".palette-input input").fill("联动阅读");
await page.locator(".palette-item").filter({ hasText: "联动阅读" }).click();
await linked.getByLabel("查出处").fill("Example");
await linked.getByLabel("查出处").press("Enter");
await linked.locator("summary").click();
await linked.getByLabel("comparison.pdf").check();
await linked.locator(".linked-hit").filter({ hasText: "Third" }).click();
await linked.getByText("定位原文").click();
await page.waitForSelector('.pdf-page [data-block="p3"]');
await page.waitForFunction(() => document.querySelector(".page-input")?.value === "3");
await page.keyboard.press("Control+Tab");
await page.waitForSelector(".slide-mark");
await page.evaluate(() => { document.documentElement.dataset.theme = "light"; });
await page.click(".tab-switch button:has-text('卡片')");
await page.waitForTimeout(2500);
await shot("19-cards");
await app.close();
if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}
console.log("UI smoke passed · screenshots in " + out);
