// UI smoke test for the demo shop (no LLM needed).
// Usage: node scripts/smoke-ui.mjs [baseUrl] [screenshotDir]
import { chromium } from "playwright";

const base = process.argv[2] ?? "http://localhost:3100";
const shots = process.argv[3];
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1360, height: 860 } });
const check = (cond, msg) => { console.log(`${cond ? "✓" : "✗"} ${msg}`); if (!cond) process.exitCode = 1; };

await page.goto(base);
await page.getByTestId("product-tent-2p").getByRole("button", { name: "Add" }).click();
await page.getByTestId("product-boots-m").getByRole("button", { name: "Add" }).click();
await page.waitForFunction(() => document.querySelector("[data-testid=total]")?.textContent === "$438.00");
check(true, "cart total is $438.00 after adding tent + boots");

// BUG 2: coupon makes total go UP
await page.getByPlaceholder("Coupon code").fill("WINTER10");
await page.getByRole("button", { name: "Apply" }).click();
await page.waitForTimeout(500);
const total = await page.getByTestId("total").textContent();
check(total === "$481.80", `BUG 2 reproduces: WINTER10 total is ${total} (should be $394.20)`);

// BUG 1: checkout with gift wrap crashes
await page.getByLabel("Gift wrap (+$6)").click();
await page.waitForFunction(() => document.querySelector("[data-testid=total]")?.textContent === "$487.80");
await page.getByTestId("checkout").click();
await page.getByTestId("notice").waitFor();
const notice = await page.getByTestId("notice").textContent();
check(/went wrong/i.test(notice ?? ""), `BUG 1 reproduces: checkout shows "${notice}"`);

await page.getByText(/BugWitness evidence captured/).click();
const evidence = await page.locator(".evidence li").allTextContents();
check(evidence.some((e) => /✗ app:checkout — Cannot read properties of undefined/.test(e)), `evidence has the real error: ${evidence.at(-1)}`);
if (shots) await page.screenshot({ path: `${shots}/shop.png` });
await browser.close();
