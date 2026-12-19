// One snapshot per component page of the site: the demos are the visual source of truth of the system, and
// verify-ds.py reads text, not pixels (DESIGN.md › Versioning, release checklist step 0). v6.1.0.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PAGE = pathToFileURL(path.join(ROOT, 'index.html')).href;

// the component pages, read from the registry the site ships: a new component gets its snapshot with no edit here
const pages = JSON.parse(fs.readFileSync(path.join(ROOT, 'r', 'registry.json'), 'utf8')).items
  .map((it) => JSON.parse(fs.readFileSync(path.join(ROOT, 'r', `${it.name}.json`), 'utf8')))
  .map((it) => ({ name: it.name, id: String((it.meta && it.meta.amaca && it.meta.amaca.site) || '').split('#')[1] }))
  .filter((p) => p.id);

// the pages that teach the system without being a component (v6.2.0): nobody watched the MCP block "Does it work",
// rewritten in 6.1.0, or the Law and Conventions tables. The Changelog stays out: it grows every release, so its
// snapshot would change on purpose every time. Prefixed, so a page never shares a snapshot name with a component.
const GUIDE = ['overview', 'documentation', 'principles', 'conventions', 'law', 'voice', 'accessibility'];
pages.push(...GUIDE.map((id) => ({ name: `page-${id}`, id, guide: true })));

// what changes on every run and is not the system: the live chat demo (its anatomy is shot), the numbers that count
// up and the loader's mark (an SVG that animates inside its own file, where no animation setting reaches). The
// loader's cycling label is hidden in screenshot.css: a mask takes the size of a word that changes. The Overview's
// mark is the same kind of SVG, and its glow spills past the image, so its whole card is masked (v6.2.0: the first
// update of page-overview never found two equal frames).
const MASK = ['.chat-demo', '[data-count-to]', '[data-pie-total]', 'img[src*="logo-loader"]', '.card:has(> img[src="assets/logo.svg"])'];

// The same page must draw the same pixels. A demo sits at a fraction of a pixel (a line of text is 17.6px tall), and
// which way the browser rounds it depends on how it was painted before: an entrance gives a block a layer of its own,
// and what was painted there keeps its rounding after the layer is gone. Two runs of one commit had the same layout to
// the fourth decimal and a row a pixel higher or lower, on another page every time (v6.3.0; toast-05 in CI before).
// So the page's boxes are built again just before the shot, with every transition and animation at its end: no history,
// one rounding. It happens within one task, so no observer of the page sees it, and nothing is moved or hidden. The
// time wheels end their snap on a fractional offset, a different one on each run: every scroll offset comes back whole.
async function drawAfresh(page) {
  await page.evaluate(async () => {
    const still = document.createElement('style');
    still.id = 'visual-still';
    still.textContent = '*,*::before,*::after{transition:none!important;animation-duration:0s!important;animation-delay:0s!important;scroll-behavior:auto!important}';
    document.head.append(still);
    const at = [document.scrollingElement, ...document.body.querySelectorAll('*')].filter((e) => e.scrollTop || e.scrollLeft).map((e) => [e, Math.round(e.scrollTop), Math.round(e.scrollLeft)]);
    const { body } = document, display = body.style.display;
    body.style.display = 'none';
    body.getBoundingClientRect();   // the old boxes are gone
    body.style.display = display;
    body.getBoundingClientRect();   // and these are new
    for (const [e, top, left] of at) { e.scrollTop = top; e.scrollLeft = left; }
    for (let k = 0; k < 2; k++) await new Promise((r) => requestAnimationFrame(r));
  });
}

for (const p of pages) {
  test(p.name, async ({ page }) => {
    // the date picker opens on today: a fixed day keeps its snapshot the same tomorrow
    await page.clock.setFixedTime(new Date('2026-11-22T10:00:00'));
    // offline: the page's one network request is the analytics module, which draws nothing; every test fetched it again
    await page.route(/^https?:/, (r) => r.abort());
    await page.goto(`${PAGE}#${p.id}`);
    await page.evaluate(() => document.fonts.ready);
    const section = page.locator(`section.section#${p.id}`);
    await expect(section).toHaveClass(/\bactive\b/);
    // an SVG that loops by SMIL (the Principles easing curve) is not stopped by animations: 'disabled'; it is paused
    // at its first frame. Only on the guide pages, so no component snapshot moves.
    if (p.guide) await section.evaluate((el) => el.querySelectorAll('svg').forEach((s) => { s.pauseAnimations(); s.setCurrentTime(0); }));
    await page.waitForTimeout(1500);   // the page's own entrance, settled
    // one snapshot per subsection, not per page: 0.1% of a whole page is a card's border on ten cards, so a page-sized
    // shot let a one-step border change pass; a subsection is the size the threshold was measured on (v6.1.0)
    const blocks = section.locator(':scope > .page-header, :scope > .subsection');
    const n = await blocks.count();
    expect(n).toBeGreaterThan(0);
    for (let i = 0; i < n; i++) {
      // A block reveals when it comes into view (the page's reading entrance, --d-slow, up to eight --d-instant
      // steps) and a chart draws then (--d-draw after its delays). Shooting while it entered gave a different frame on
      // a slower runner (chart-06 in CI, 2026-11-23): the block is brought into view first and given its time.
      await blocks.nth(i).scrollIntoViewIfNeeded();
      await page.waitForTimeout((await blocks.nth(i).locator('.chart-plot, .pie, [data-pie-total]').count()) ? 2600 : 1600);
      await drawAfresh(page);
      await expect(blocks.nth(i)).toHaveScreenshot(`${p.name}-${String(i + 1).padStart(2, '0')}.png`, { mask: MASK.map((m) => page.locator(m)) });
      await page.evaluate(() => document.getElementById('visual-still').remove());   // the next block enters as a reader sees it
    }
  });
}
