// Browser smoke test: opens dist HTML from file://, checks for errors, CSP violations and
// network requests, and drives the main flow. Usage: node tests/smoke.mjs [screenshotDir]
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const file = path.join(root, "dist", "fehb-2027-cost-comparator.html");
const shots = process.argv[2];
const fail = (m) => { console.error("FAIL:", m); process.exitCode = 1; };

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
const errors = [], requests = [];
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
page.on("pageerror", (e) => errors.push(e.message));
page.on("request", (r) => { if (!r.url().startsWith("file:") && !r.url().startsWith("blob:") && !r.url().startsWith("data:")) requests.push(r.url()); });

await page.goto(pathToFileURL(file).href);
await page.check("#ack");
await page.selectOption("#in-state", "VA");
await page.selectOption("#in-county", "51059");
const zipVisible = await page.isVisible("#in-zip");
let status = await page.textContent("#eligible-status");
console.log("Fairfax, no ZIP:", status, "| ZIP field visible:", zipVisible);
if (!/available/.test(status)) fail("no eligibility status");
const rowCount = await page.locator("table.results tbody tr").count();
console.log("result rows:", rowCount);
if (rowCount < 5) fail("too few results");
await page.click("button[data-preset=heavy]");
await page.selectOption("#in-enrollment", "Self & Family");
const firstTotal = await page.locator("table.results tbody tr").first().locator("td.strong").textContent();
console.log("cheapest family/heavy:", firstTotal);
// Detail dialog
await page.locator("table.results tbody tr").first().locator("button.linklike").click();
if (!(await page.isVisible("#detail"))) fail("detail dialog did not open");
if (shots) await page.screenshot({ path: path.join(shots, "detail.png") });
await page.click("#detail-close");
// Compare two plans
const boxes = page.locator("table.results tbody input[type=checkbox]");
await boxes.nth(0).check(); await boxes.nth(1).check();
if (!(await page.isVisible("#compare-section"))) fail("compare section hidden");
// Share link round trip
const hashUrl = await page.evaluate(() => { document.getElementById("btn-link").click(); return null; });
await page.waitForTimeout(200);
const href = page.url();
if (!href.includes("#s=")) fail("share link not set");
const p2 = await browser.newPage();
p2.on("pageerror", (e) => errors.push("p2: " + e.message));
await p2.goto(href);
await p2.check("#ack");
const enr = await p2.inputValue("#in-enrollment");
if (enr !== "Self & Family") fail("scenario not restored from link: " + enr);
// CSV export
const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#btn-csv")]);
console.log("CSV download:", dl.suggestedFilename());
if (shots) {
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: path.join(shots, "full.png"), fullPage: true });
  const m = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await m.goto(pathToFileURL(file).href);
  const overflow = await m.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  if (overflow) fail("horizontal page scroll at phone width");
  await m.screenshot({ path: path.join(shots, "phone.png") });
}
if (errors.length) fail("console errors: " + errors.join(" | "));
if (requests.length) fail("network requests: " + requests.join(", "));
await browser.close();
console.log(process.exitCode ? "SMOKE FAILED" : "SMOKE OK");
