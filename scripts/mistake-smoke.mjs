// Run after npm run build. All exercises, edits and backups stay in an isolated profile.
import { _electron as electron } from "playwright-core";
import { mkdirSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";

const profile = path.resolve("test-results/mistakes-" + Date.now());
const out = path.resolve("test-results/mistakes");
mkdirSync(out, { recursive: true });
const open = async (...files) => electron.launch({
  executablePath: (await import("electron")).default,
  args: [".", "--user-data-dir=" + profile, "--lang=zh-CN", ...(process.platform === "linux" ? ["--no-sandbox"] : []),
    ...files.map(f => path.resolve("fixtures", f))],
});
const errors = [];
let app = await open("同类题练习.txt", "错题示例.md");
let page = await app.firstWindow();
const shot = async name => page.screenshot({ path: path.join(out, name + ".png"), timeout: 3500 });
const button = name => page.getByRole("button", { name, exact: true });
try {
  page.setDefaultTimeout(7000);
  page.on("pageerror", e => errors.push(e.message));
  await page.setViewportSize({ width: 1300, height: 820 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1300, 820));
  await page.locator('.text-column [data-block="b1"]').filter({ hasText: "求导数" }).waitFor();
  await page.waitForTimeout(450);
  await page.evaluate(() => {
    const range = document.createRange();
    range.selectNodeContents(document.querySelector('.text-column [data-block="b1"]'));
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    document.querySelector(".reader").dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  });
  await page.locator(".selbar").getByText("记错题").click();
  await page.locator(".toast").first().waitFor({ state: "hidden", timeout: 6000 });
  await shot("editor");
  assert.equal(await page.locator(".mb-content [placeholder]").count(), 0);
  await page.getByLabel("考点（可选）").fill("链式法则");
  await page.getByLabel("错因与订正（可选）").fill("漏乘内层导数 2。正确结果为 6(2x + 1)^2。");
  await button("保存").click();
  const hits = page.locator(".mb-recs article");
  await hits.first().waitFor();
  assert.equal(await hits.count(), 3, await hits.allTextContents());
  assert.doesNotMatch(await page.locator(".mb-recs").innerText(), /解析：|答案：|方差|定积分|2x \+ 1/);
  await page.waitForTimeout(3800);
  await shot("recommended");
  await hits.filter({ hasText: "sin(4x)" }).getByText("练习", { exact: true }).click();
  assert.doesNotMatch(await page.locator(".mb-practice").innerText(), /cos/);
  await page.getByLabel("我的作答").fill("4cos(4x)");
  await button("核对").click();
  await page.locator(".mb-stem").filter({ hasText: "4cos" }).waitFor();
  await shot("check");
  await button("记错题").click();
  await button("保存").click();
  await page.locator(".mb-list button").nth(1).click();
  await button("重做").click();
  assert.doesNotMatch(await page.locator(".mb-practice").innerText(), /漏乘/);
  await button("核对").click();
  await page.getByText(/漏乘内层/).waitFor();
  await page.locator(".mb-practice").getByText("已掌握").click();
  await page.getByText("1 道待复习 · 1 道已掌握").waitFor();
  await page.locator(".mb-tabs").getByText("已掌握").click();
  assert.equal(await page.locator(".mb-list button").count(), 1);
  await page.setViewportSize({ width: 960, height: 620 });
  for (const theme of ["dark", "sepia"]) {
    await page.evaluate(t => document.documentElement.dataset.theme = t, theme);
    await hits.first().waitFor();
    assert.equal(await page.evaluate(() => [".mb-window", ".mb-content", ".mb-columns aside", ".titlebar"].some(s => {
      const el = document.querySelector(s);
      return el.scrollWidth > el.clientWidth + 1;
    })), false);
    await shot(theme);
  }
  await hits.filter({ hasText: "sin(4x)" }).getByTitle("查看原文").click();
  await page.locator(".located").filter({ hasText: "sin(4x)" }).waitFor();
  await app.close();

  app = await open();
  page = await app.firstWindow();
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.setSize(1300, 820);
    window.show();
  });
  await page.setViewportSize({ width: 1300, height: 820 });
  await page.waitForTimeout(450);
  page.setDefaultTimeout(7000);
  page.on("pageerror", e => errors.push(e.message));
  await button("错题集").click();
  await page.getByText("1 道待复习 · 1 道已掌握").waitFor();
  await button("新增").click();
  await page.getByLabel("题干", { exact: true }).fill("给定一段 C 程序，判断循环结束后的输出结果。");
  await button("保存").click();
  await page.locator(".mb-recs article").filter({ hasText: "printf" }).first().waitFor();
  await button("编辑").click();
  await page.getByLabel("考点（可选）").fill("循环");
  await button("保存").click();
  await page.locator(".mb-list").getByText(/待复习 · 循环/).waitFor();
  const backup = path.join(profile, "backup.json");
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath });
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filePath] });
  }, backup);
  await page.evaluate(() => window.subaudi.export());
  await page.locator(".mb-content").getByText("删除").click();
  await page.locator(".dialog").getByText("删除", { exact: true }).click();
  await page.getByText("1 道待复习 · 1 道已掌握").waitFor();
  await page.evaluate(() => window.subaudi.restore());
  assert.equal(await page.evaluate(async () => (await window.subaudi.state()).mistakes.length), 3);
  assert.deepEqual(errors, []);
  console.log("Mistake book smoke passed", out);
} catch (error) {
  await shot("failure").catch(() => {});
  throw error;
} finally {
  await app.close();
}
