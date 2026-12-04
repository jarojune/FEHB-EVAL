// Browser smoke test: opens dist HTML from file://, checks for errors, CSP violations and
// network requests, and drives the main flow. Usage: node tests/smoke.mjs [screenshotDir]
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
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
if ((await page.inputValue("#use-primaryCare")) !== "6") fail("heavy preset for Self should have 6 primary care visits");
await page.selectOption("#in-enrollment", "Self & Family");
// Preset counts rescale with enrollment type (x3 for Self & Family; admissions don't scale).
if ((await page.inputValue("#use-primaryCare")) !== "18") fail("preset did not rescale for Self & Family");
if ((await page.inputValue("#use-inpatientAdmission")) !== "1") fail("admissions should not scale");
if ((await page.getAttribute("button[data-preset=heavy]", "aria-pressed")) !== "true") fail("heavy preset not marked active");
await page.selectOption("#in-enrollment", "Self Plus One");
if ((await page.inputValue("#use-primaryCare")) !== "12") fail("preset did not rescale for Self Plus One");
// Edited counts are left alone.
await page.fill("#use-specialist", "5");
await page.selectOption("#in-enrollment", "Self");
if ((await page.inputValue("#use-specialist")) !== "5") fail("edited counts should not be rescaled");
if (!/edited/.test(await page.textContent("#use-note"))) fail("missing edited-counts note");
await page.click("button[data-preset=heavy]");
await page.selectOption("#in-enrollment", "Self & Family");
// The results table scrolls inside a bounded box, so its horizontal scrollbar is on screen.
const box = page.locator("#results-scroll");
await box.scrollIntoViewIfNeeded();
const geo = await box.evaluate((el) => {
  el.scrollIntoView({ block: "start" });
  const r = el.getBoundingClientRect();
  const before = el.querySelector("tbody th.plan-col").getBoundingClientRect().left;
  el.scrollLeft = 400;
  const after = el.querySelector("tbody th.plan-col").getBoundingClientRect().left;
  const out = { bottom: r.bottom, vh: window.innerHeight, wide: el.scrollWidth > el.clientWidth, tall: el.scrollHeight > el.clientHeight, before, after };
  el.scrollLeft = 0;
  return out;
});
console.log("results box:", JSON.stringify(geo));
if (geo.bottom > geo.vh + 1) fail("results box taller than the viewport; horizontal scrollbar would be off screen");
if (!geo.tall) fail("expected the results box to scroll vertically");
if (geo.wide && Math.abs(geo.before - geo.after) > 1) fail("plan column did not stay in place while scrolling sideways");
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
// Print report: beforeprint fills #print-report; print media shows only the report.
await page.evaluate(() => window.dispatchEvent(new Event("beforeprint")));
const rep = await page.evaluate(() => {
  const r = document.getElementById("print-report");
  return { h1: r.querySelector("h1")?.textContent, summaryRows: r.querySelectorAll("table.summary tbody tr").length,
    plans: r.querySelectorAll("section.report-plan h3").length, sideBySide: [...r.querySelectorAll("h2")].some((e) => e.textContent === "Side by side"),
    text: r.textContent };
});
if (!/plan cost comparison/.test(rep.h1 || "")) fail("print report header missing");
if (rep.summaryRows < 2 || rep.plans !== 2 || !rep.sideBySide) fail("print report incomplete: " + JSON.stringify({ ...rep, text: undefined }));
if (/\[object |undefined|NaN|null/.test(rep.text)) fail("print report has placeholder text");
await page.emulateMedia({ media: "print" });
if (!(await page.isVisible("#print-report")) || (await page.isVisible("#results"))) fail("print media should show only the report");
if (shots) await page.pdf({ path: path.join(shots, "report.pdf"), format: "Letter" });
await page.emulateMedia({ media: "screen" });
if (await page.isVisible("#print-report")) fail("print report visible on screen");
// Split by person (issue #4): heavy Self & Family preset spread evenly, then all on Person 1.
if (!(await page.isVisible("#split-controls"))) fail("split toggle hidden for Self & Family");
await page.check("#in-split");
const p1 = () => page.inputValue("#use-primaryCare-p1");
if ((await p1()) !== "6" || (await page.inputValue("#use-primaryCare-p3")) !== "6") fail("even split should give 6 primary care visits each");
if ((await page.textContent("#use-total-primaryCare")) !== "18") fail("household total missing");
await page.selectOption("#in-split-fill", "person1");
if ((await p1()) !== "18" || (await page.inputValue("#use-primaryCare-p2")) !== "0") fail("Person 1 fill did not move all use");
if ((await page.getAttribute("button[data-preset=heavy]", "aria-pressed")) !== "true") fail("heavy preset should stay active after re-splitting");
await page.fill("#use-specialist-p2", "3");
if ((await page.textContent("#use-total-specialist")) !== String(24 + 3)) fail("household total did not update");
await page.locator("table.results tbody tr").first().locator("button.linklike").click();
if (!(await page.locator("#detail-body h3", { hasText: "By person" }).count())) fail("detail view lacks the per-person table");
if (!/Embedded|Aggregate|Family amount only/.test(await page.textContent("#detail-body dl.facts"))) fail("detail view lacks the family-limit note");
if (shots) await page.screenshot({ path: path.join(shots, "detail-split.png") });
await page.click("#detail-close");
if (shots) { await page.locator("table.use").first().scrollIntoViewIfNeeded(); await page.screenshot({ path: path.join(shots, "split.png") }); }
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
if (!(await p2.isChecked("#in-split")) || (await p2.inputValue("#use-specialist-p2")) !== "3") fail("per-person counts not restored from link");
await p2.selectOption("#in-enrollment", "Self");
if (await p2.isVisible("#split-controls")) fail("split toggle should be hidden for Self");
if ((await p2.inputValue("#use-specialist")) !== "27") fail("Self should show the household total");
// Every plan has a specialty-drug cost, so specialty fills must not leave any plan unranked.
await p2.fill("#rx-specialty", "12");
await p2.dispatchEvent("#rx-specialty", "input");
await p2.dispatchEvent("#rx-specialty", "change");
if (await p2.locator("#results .callout.bad").count()) fail("unexpected insufficient-data warning with complete data");
// Insufficient data: a copy of the page with no specialty tier for FEP Blue Focus. That plan must
// be flagged above the results and listed last, not ranked.
const html = fs.readFileSync(file, "utf8");
const m = html.match(/(<script type="application\/json" id="fehb-data">)([\s\S]*?)(<\/script>)/);
if (!m) fail("data block not found");
const gap = JSON.parse(m[2]);
for (const pl of gap.plans) if (pl.id.startsWith("13::")) delete pl.benefits.in.rx.specialty;
const gapFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "fehb-smoke-")), "gap.html");
fs.writeFileSync(gapFile, html.replace(m[0], () => m[1] + JSON.stringify(gap).replace(/</g, "\\u003c") + m[3]));
const p3 = await browser.newPage();
p3.on("pageerror", (e) => errors.push("p3: " + e.message));
await p3.goto(pathToFileURL(gapFile).href + new URL(href).hash);
await p3.check("#ack");
await p3.selectOption("#in-enrollment", "Self");
await p3.fill("#rx-specialty", "12");
await p3.dispatchEvent("#rx-specialty", "input");
await p3.dispatchEvent("#rx-specialty", "change");
const notice = await p3.locator("#results .callout.bad").textContent().catch(() => "");
if (!/insufficient data/.test(notice) || !/specialty drugs/.test(notice)) fail("no insufficient-data warning above the results: " + notice);
const totals = await p3.$$eval("table.results tbody td.strong", (tds) => tds.map((t) => t.innerText));
if (/Not ranked/.test(totals[0]) || !/Not ranked/.test(totals[totals.length - 1])) fail("unranked plans should be listed last");
console.log("insufficient data:", notice.split(".")[0], "| last row:", totals[totals.length - 1].replace(/\n/g, " "));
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
