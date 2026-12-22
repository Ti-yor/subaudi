// Run after npm run build. Isolated profile, fake credential and in-process model stub.
import { _electron as electron } from "playwright-core";
import assert from "node:assert/strict";
import { readFileSync, mkdirSync } from "node:fs";
import path from "node:path";

const [sample] = JSON.parse(readFileSync("evals/practice.json", "utf8"));
const out = path.resolve("test-results/variants");
mkdirSync(out, { recursive: true });
const app = await electron.launch({
  executablePath: (await import("electron")).default,
  args: [".", "--user-data-dir=" + path.join(out, "profile-" + Date.now()), "--lang=zh-CN",
    ...(process.platform === "linux" ? ["--no-sandbox"] : [])],
});
const page = await app.firstWindow();
const errors = [];
page.on("pageerror", e => errors.push(e.message));
page.setDefaultTimeout(7000);
const button = name => page.getByRole("button", { name, exact: true });
const shot = name => page.screenshot({ path: path.join(out, name + ".png"), timeout: 4000 });
const calls = () => app.evaluate(() => globalThis.inputs);
try {
  await app.evaluate(({ safeStorage, BrowserWindow }, sample) => {
    safeStorage.setUsePlainTextEncryption?.(true);
    const win = BrowserWindow.getAllWindows()[0];
    win.setSize(1280, 840);
    win.show();
    globalThis.inputs = [];
    globalThis.fetch = async (_, { body, signal }) => {
      const request = JSON.parse(body);
      globalThis.inputs.push(JSON.parse(request.messages[1].content));
      if (globalThis.inputs.length === 3) {
        return new Promise((_, reject) => signal.addEventListener("abort", () => reject(Error("aborted"))));
      }
      const response = globalThis.inputs.length === 1 ? sample.example : { ...sample.example, question: sample.question };
      return new Response(JSON.stringify({
        model: "offline-fixture", usage: { prompt_tokens: 150, completion_tokens: 80, total_tokens: 230 },
        choices: [{ finish_reason: "stop", message: { content: JSON.stringify(response) } }],
      }));
    };
  }, sample);
  await page.setViewportSize({ width: 1280, height: 840 });
  await page.waitForSelector(".welcome");
  await button("错题集").click();
  await page.getByLabel("题干", { exact: true }).fill(sample.question);
  await page.getByLabel("考点（可选）").fill(sample.topic);
  await page.getByLabel("错因与订正（可选）").fill("private note");
  await button("保存并找同类题").click();
  await page.getByText(/本地暂未找到同类题/).waitFor();
  await page.locator(".mb-ai").getByText("设置 AI 服务").click();
  await page.locator(".settings input[type=password]").fill("test-only-fake-key");
  await page.locator(".settings").getByText("保存", { exact: true }).click();
  await page.getByText("设置已保存").waitFor();
  await page.locator(".settings").getByText("关闭", { exact: true }).click();
  await button("生成一道同类题").click();
  await page.locator(".dialog").getByText("取消").click();
  assert.deepEqual(await calls(), []);
  await page.getByLabel("练习难度").selectOption(sample.level);
  await button("生成一道同类题").click();
  await button("确认生成").click();
  await button("练这道 AI 题").waitFor();
  assert.deepEqual(await calls(), [{ question: sample.question, topic: sample.topic, level: sample.level }]);
  assert.equal(await page.evaluate(async () => (await window.subaudi.state()).usage.spent), 230);
  assert.ok(!(await page.locator(".mb-window").innerText()).includes(sample.example.answer));
  await page.waitForTimeout(4200);
  await shot("practice");
  await button("换一道").click();
  await button("确认生成").click();
  await page.locator(".mb-ai [role=alert]").filter({ hasText: "重复" }).waitFor();
  await button("换一道").click();
  await button("确认生成").click();
  await page.waitForFunction(async () => (await window.subaudi.state()).usage.calls === 3);
  await button("停止生成").click();
  await page.locator(".mb-ai [role=alert]").filter({ hasText: "取消" }).waitFor();
  await button("练这道 AI 题").click();
  assert.ok(!(await page.locator(".mb-practice").innerText()).includes(sample.example.answer));
  await button("完成作答，开始核对").click();
  await page.getByText(sample.example.answer, { exact: false }).waitFor();
  await shot("answer");
  await button("也记为错题").click();
  await button("保存并找同类题").click();
  await page.getByText("2 道待复习 · 0 道已掌握").waitFor();
  const records = await page.evaluate(async () => (await window.subaudi.state()).mistakes);
  assert.equal(records.find(i => i.generated).question, sample.example.question);
  assert.equal(records.find(i => !i.generated).variant.question, sample.example.question);
  await page.evaluate(async () => {
    const api = window.subaudi;
    const { settings } = await api.state();
    await api.settings({ ...settings, budget: 1 });
  });
  await button("生成一道同类题").click();
  await button("确认生成").click();
  await page.locator(".mb-ai [role=alert]").filter({ hasText: "上限" }).waitFor();
  await page.evaluate(async () => {
    const api = window.subaudi;
    const { settings } = await api.state();
    await api.settings({ ...settings, budget: 0, cloud: false });
  });
  await button("生成一道同类题").click();
  await button("确认生成").click();
  await page.locator(".mb-ai [role=alert]").filter({ hasText: "关闭" }).waitFor();
  // Check the IPC privacy gate separately from the UI. No request may escape
  // from a linked, local-only document, even if the caller bypasses the button.
  const result = await page.evaluate(async file => {
    const api = window.subaudi;
    const { settings, mistakes } = await api.state();
    await api.settings({ ...settings, cloud: true });
    const [doc] = await api.importPaths([file], false);
    await api.cloud(doc.id, false);
    const item = { ...mistakes[0], id: crypto.randomUUID(), source: { doc: doc.id, block: "b1" } };
    await api.saveMistake(item);
    try { await api.generatePractice(item.id, "基础巩固", crypto.randomUUID()); }
    catch (e) { return String(e); }
    return "";
  }, path.resolve("fixtures/错题示例.md"));
  assert.match(result, /仅本地/);
  const preserved = await page.evaluate(async () => {
    const api = window.subaudi;
    const read = async id => (await api.state()).mistakes.find(i => i.id === id);
    const item = (await api.state()).mistakes.find(i => i.variant);
    await api.saveMistake({ ...item, mastered: true });
    const kept = (await read(item.id)).variant?.question;
    await api.saveMistake({ ...item, topic: "更新考点" });
    return [kept, !!(await read(item.id)).variant];
  });
  assert.deepEqual(preserved, [sample.example.question, false]);
  assert.equal((await calls()).length, 3);
  assert.deepEqual(errors, []);
  console.log("AI practice smoke passed (mock model)", out);
} catch (e) {
  await shot("failure").catch(() => {});
  throw e;
} finally { await app.close(); }
