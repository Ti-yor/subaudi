import { _electron as electron } from "playwright-core";
import { PDFDocument, degrees } from "pdf-lib";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import assert from "node:assert/strict";

const full = process.argv.includes("--full");
const executablePath = path.resolve(full ? "release" : "release/reader", "win-unpacked/Subaudi.exe");
const root = path.resolve("test-results", "reader-" + Date.now());
await mkdir(root, { recursive: true });
const pdf = await PDFDocument.create();
for (const angle of [0, 90, 270, 0, 0]) {
  const p = pdf.addPage([600, 800]);
  p.setRotation(degrees(angle));
  p.drawText("Subaudi " + angle + " Subaudi", { x: 100, y: 400 });
}
const original = path.join(root, "mixed.pdf");
const backup = path.join(root, "reader.json");
const { writeFile } = await import("node:fs/promises");
await writeFile(original, await pdf.save());
let snapshot;
for (const profile of ["source", "destination"]) {
  const app = await electron.launch({
    executablePath,
    args: ["--user-data-dir=" + path.join(root, profile)],
    timeout: 20000,
  });
  try {
    const page = await app.firstWindow({ timeout: 15000 });
    page.setDefaultTimeout(10000);
    await page.waitForSelector(".welcome");
    assert.equal(await page.locator(".tab-switch").count(), Number(full));
    assert.deepEqual(await page.evaluate(async () => (await window.subaudi.state()).components), { ocr: full, anki: full });
    await app.evaluate(({ dialog }, file) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: file });
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
      dialog.showMessageBox = async (_, options) => { throw Error(options.detail); };
    }, backup);
    if (profile === "source") {
      await page.evaluate(file => window.subaudi.importPaths([file], false), original);
    } else {
      await page.keyboard.press("Control+,");
      await page.getByText("数据与备份", { exact: true }).first().dispatchEvent("click");
      await page.getByText("恢复", { exact: true }).dispatchEvent("click");
      await page.waitForFunction(async () => (await window.subaudi.state()).docs.length === 1);
      await page.waitForTimeout(600);
      const restored = await page.evaluate(async () => (await window.subaudi.state()).session);
      assert.deepEqual(Object.values(restored.bookmarks)[0].pages, [2]);
      assert.equal(Object.values(restored.positions)[0].page, 2);
    }
    await page.reload();
    await page.waitForSelector('[data-page-number="2"] canvas');
    const input = page.locator('.page-input');
    if (profile === "source") {
      await input.fill("1.5");
      await input.press("Enter");
      assert.equal(await input.inputValue(), "1");
      await input.fill("2");
      await input.press("Enter");
      await page.click('[title="为本页加书签"]');
      await page.selectOption(".zoom-select", "200");
      await page.waitForTimeout(500);
      snapshot = await page.evaluate(async () => {
        const api = window.subaudi;
        const doc = (await api.state()).docs[0].id;
        const el = document.querySelector('[data-page-number="2"]');
        document.querySelector(".pdf-scroll").scrollTop = el.offsetTop + el.offsetHeight / 3;
        const canvas = document.createElement("canvas");
        canvas.getContext("2d").drawImage(el.querySelector("canvas"), 0, 0, 300, 150);
        const bytes = new Uint8Array(await (await new Promise(resolve => canvas.toBlob(resolve))).arrayBuffer());
        const image = await api.saveRegion(doc, bytes);
        await api.annotate({ id: "test", doc, note: "test", created: new Date().toISOString(), color: "yellow",
          anchor: { doc, block: "p2", quote: "figure", start: 0, end: 0,
            region: { page: 1, rect: [0, 0, 1, 1], image } } });
        return api.regionImage(image);
      });
      await page.waitForTimeout(1400);
      await page.evaluate(() => window.subaudi.export(true));
      const records = JSON.parse(await readFile(backup, "utf8"));
      assert.equal(records.documents.length, 1);
    } else {
      await page.waitForTimeout(800);
      assert.equal(await page.inputValue(".zoom-select"), "200");
      const fraction = await page.evaluate(() => {
        const el = document.querySelector('[data-page-number="2"]');
        return (document.querySelector(".pdf-scroll").scrollTop - el.offsetTop) / el.offsetHeight;
      });
      console.log("Restored fraction", fraction);
      assert.ok(Math.abs(fraction - 1/3) < 0.01);
      const image = await page.evaluate(async () => {
        const note = (await window.subaudi.state()).annotations[0];
        return window.subaudi.regionImage(note.anchor.region.image);
      });
      assert.equal(image, snapshot);
      await page.waitForSelector('[title="移除本页书签"]');
      assert.equal(await input.inputValue(), "2");
      await input.fill("4");
      await input.press("Enter");
      await page.waitForTimeout(350);
      await page.selectOption(".zoom-select", "100");
      await page.waitForTimeout(350);
      await page.locator('[title="返回跳转前的位置"]').dispatchEvent("click");
      await page.waitForTimeout(500);
      assert.equal(await input.inputValue(), "2");
      assert.equal(await page.inputValue(".zoom-select"), "200");
      const drift = await page.evaluate(() => {
        const el = document.querySelector('[data-page-number="2"]');
        return document.querySelector(".pdf-scroll").scrollTop - el.offsetTop - el.offsetHeight / 3;
      });
      console.log("Return drift (px)", drift);
      assert.ok(Math.abs(drift) < 2);
      await page.keyboard.press("Control+f");
      const find = page.locator(".find-bar input");
      await find.fill("subaudi");
      const checkHit = async (i, n) => {
        await page.waitForFunction(([i, n]) => {
          const r = CSS.highlights.get("reader-find")?.values().next().value;
          return document.querySelector(".find-bar [role=status]")?.textContent.trim() === i + " / 10"
            && r?.toString() === "Subaudi"
            && r.startContainer.parentElement.closest(".pdf-page").dataset.pageNumber === String(n)
            && r.getBoundingClientRect().height > 0;
        }, [i, n]);
      };
      await checkHit(1, 1);
      await find.press("Enter");
      await checkHit(2, 1);
      await find.press("Enter");
      await checkHit(3, 2);
      await find.press("Shift+Enter");
      await checkHit(2, 1);
      await find.press("Shift+Enter");
      await find.press("Shift+Enter");
      await checkHit(10, 5);
      await find.press("Escape");
      assert.equal(await page.locator(".find-bar").count(), 0);
      await page.keyboard.press("Control+k");
      await page.waitForSelector(".palette");
      await page.keyboard.press("Control+,");
      assert.equal(await page.locator(".scrim").count(), 1);
      await page.keyboard.press("Escape");
      await input.fill("2");
      await input.press("Enter");
      await page.waitForTimeout(400);
      await page.locator('.reader-bar [title="更多"]').dispatchEvent("click");
      await page.getByText("本页文字", { exact: true }).first().dispatchEvent("click");
      await page.locator(".transcript").getByText("修正", { exact: true }).dispatchEvent("click");
      await page.locator(".transcript textarea").fill("revised page two");
      await input.fill("4");
      await input.press("Enter");
      await page.waitForTimeout(400);
      assert.equal(await input.inputValue(), "4");
      await page.locator(".transcript").getByText("保存", { exact: true }).dispatchEvent("click");
      await page.waitForSelector(".transcript textarea", { state: "detached" });
      const blocks = await page.evaluate(async () => {
        const api = window.subaudi;
        return (await api.doc((await api.state()).docs[0].id)).blocks;
      });
      assert.equal(blocks.find(b => b.id === "p2").text, "revised page two");
      assert.ok(blocks.find(b => b.id === "p4").text.includes("Subaudi"));
      console.log("Find, modal keyboard isolation and correction ownership passed");
      await page.locator('.transcript [aria-label="关闭"]').dispatchEvent("click");

    }
    await page.selectOption(".zoom-select", "width");
    await page.waitForTimeout(500);
    const dims = await page.locator(".pdf-page").evaluateAll(els => els.slice(0, 3).map(e => [e.offsetWidth, e.offsetHeight]));
    console.log(profile, dims);
    assert.ok(dims[0][0] < dims[0][1] && dims[1][0] > dims[1][1]);
    assert.equal(dims[0][0], dims[1][0]);
    if (profile === "destination") {
      const open = async file => {
        await app.evaluate(({ dialog }, file) => {
          dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
        }, file);
        await page.keyboard.press("Control+o");
      };
      const md = path.join(root, "sample.md");
      await writeFile(md, "# 介绍\n\n测试**查找**与测试查找。");
      await open(md);
      await page.waitForSelector("section.block strong");
      await page.keyboard.press("Control+f");
      await page.locator(".find-bar input").fill("测试查找");
      await page.waitForFunction(() => CSS.highlights.get("reader-find")?.values().next().value?.toString() === "测试查找");
      assert.equal(await page.locator(".find-bar [role=status]").textContent(), "1 / 2");
      await page.keyboard.press("Escape");
      console.log("Markdown across inline formatting passed");
      const encrypted = process.argv.slice(2).find(arg => arg !== "--full");
      if (encrypted) {
        await open(path.resolve(encrypted));
        const password = page.getByLabel("PDF 密码");
        await password.fill("wrong");
        await password.press("Enter");
        await page.waitForSelector(".pdf-unlock [role=alert]");
        await password.fill("read-test");
        await password.press("Enter");
        await page.waitForSelector(".pdf-page canvas");
        console.log("Encrypted PDF retry passed");
      }
      const damaged = path.join(root, "broken.pdf");
      await writeFile(damaged, "%PDF-1.4\ninvalid");
      await open(damaged);
      await page.waitForSelector(".pdf-unlock[role=alert]");
      await page.locator(".pdf-unlock button").dispatchEvent("click");
      await page.waitForSelector(".pdf-unlock[role=alert]");
      console.log("Damaged PDF retry passed");
      const long = await PDFDocument.create();
      long.context.register(long.context.stream(new Uint8Array(3 * 1024 * 1024)));
      for (let i = 0; i < 100; i++) {
        const leaf = long.addPage([600, 800]);
        leaf.drawText("test", { x: 60, y: 700 });
        leaf.drawText("test", { x: 60, y: 100 });
      }
      const textbook = path.join(root, "textbook.pdf");
      await writeFile(textbook, await long.save({ useObjectStreams: false }));
      await open(textbook);
      await page.waitForSelector(".pdf-page canvas");
      await page.keyboard.press("Control+f");
      const field = page.locator(".find-bar input");
      await field.fill("test");
      await page.waitForFunction(() => document.querySelector(".find-bar [role=status]")?.textContent.trim() === "1 / 200");
      await field.press("Shift+Enter");
      await page.waitForFunction(() => {
        const r = CSS.highlights.get("reader-find")?.values().next().value;
        if (!r || r.startContainer.parentElement.closest(".pdf-page")?.dataset.pageNumber !== "100") return false;
        const box = r.getBoundingClientRect(), scroll = document.querySelector(".pdf-scroll").getBoundingClientRect();
        return box.height > 0 && box.top >= scroll.top && box.bottom <= scroll.bottom;
      });
      assert.equal(await page.locator(".find-bar [role=status]").textContent(), "200 / 200");
      console.log("100-page document, 200 occurrences, reverse wrap and visible final hit passed");
      await promisify(execFile)(executablePath, [
        "--user-data-dir=" + path.join(root, profile), md
      ], {timeout: 12000});
      await page.waitForSelector("section.block strong");
      await page.keyboard.press("Control+Tab");
      await page.waitForSelector('[data-page-number="100"] canvas');
      await page.waitForFunction(() => document.querySelector(".find-bar [role=status]")?.textContent.trim() === "200 / 200");
      assert.equal(await field.inputValue(), "test");
      await page.keyboard.press("Control+Tab");
      await page.waitForSelector("section.block strong");
      console.log("Second-instance open and recent document switching passed");
      await page.keyboard.press("Control+Tab");
      await page.waitForSelector('[data-page-number="100"] canvas');
      const nav = page.locator(".reader-sections").getByText("导航", {exact:true});
      await nav.click();
      await page.locator(".pdf-nav").getByText("书签", {exact:true}).click();
      await page.locator(".add-mark").click();
      await page.waitForSelector('[title="移除本页书签"]');
      await page.locator(".bookmark-row .icon-btn").click();
      await page.waitForSelector('[title="为本页加书签"]');
      await page.locator(".layout-menu").click();
      await page.locator(".menu").getByText("单页", {exact:true}).click();
      await page.waitForFunction(() => document.querySelectorAll(".pdf-page").length === 1);
      await page.locator(".layout-menu").click();
      await page.locator(".menu").getByText("连续滚动", {exact:true}).click();
      await page.waitForFunction(() => document.querySelectorAll(".pdf-page").length === 100);
      assert.equal(await nav.getAttribute("aria-pressed"), "true");
      console.log("Navigation, bookmark sync and layout controls passed");
      await page.getByText("缩略图", {exact:true}).dispatchEvent("click");
      await page.waitForSelector('[data-thumb="100"] canvas');
      assert.ok(await page.locator(".thumbnail-list canvas").count() < 12);
      await page.locator('[data-thumb="99"]').dispatchEvent("click");
      await page.waitForFunction(() => document.querySelector(".page-input").value === "99");
      console.log("Lazy thumbnails and jump passed");
    }
  } finally { await app.close(); }
}

const cold = await electron.launch({
  executablePath,
  args: ["--user-data-dir=" + path.join(root, "cold"), original],
});
try {
  const page = await cold.firstWindow({timeout:15000});
  await cold.evaluate(({BrowserWindow}) => { const win = BrowserWindow.getAllWindows()[0]; win.show(); win.focus(); });
  await page.bringToFront();
  await page.waitForSelector(".pdf-page", {timeout:15000});
  await page.waitForSelector(".pdf-page canvas", {timeout:15000});
  assert.equal(await page.locator(".doc-title").textContent(), "mixed.pdf");
  console.log("Launch with PDF argument passed");
} finally { await cold.close(); }
