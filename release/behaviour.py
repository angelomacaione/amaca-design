#!/usr/bin/env python3
"""The behaviour pass (v5.3.0): what the static harness cannot see, measured in a real browser.

Every check here answers an incident of the 5.3.0 cycle that shipped as a bug, not as a choice:

  B1  charts, progress, stepper and diagrams play when they come into view, and only then — at three widths
      (the Motion and Mermaid CDN never answered on the owner's machine; a bar below the fold filled out of sight)
  B2  nothing inside an Anatomy card moves (the anatomy chart rose and drew like a demo)
  B3  every floating panel opens on top, uncovered (the listbox opened under the next heading; the time wheel
      was cut by its card)
  B4  opening and closing a modal or a drawer moves nothing behind it (the modal slid 5px on close; the fix for
      that shrank the page by 10px at open)
  B5  a link inside a demo never moves the page (Pagination's Next jumped to the top of its section)
  B6  an elbow never falls on a box's line (an edge ran along a group's border)
  B7  a field's value sits in its middle (the native select's value sat 2px high)
  B8  the Floating bar's strips and pages read like the Top navigation's: same height at every tab, the bar alone in
      its strip (the strip showed the page's cards under a pill, at another height)
  B11 no text breaks out of its control or its card: a label clipped by its own box with no ellipsis, or a control that
      runs past the panel it sits in, at 1440, 800 and 390 (v6.0.0: the download cards' segmented controls overflowed by
      28px and nothing saw it)
  B10 a download card holds still and whole: its two tabs keep one height, and no segment of its control overflows, at
      1440, 800 and 390 (v6.0.0: two cards per row overflowed all thirteen controls by up to 28px)
  B13 a link to something inside a section opens that section and lands the element below the bar (v6.0.0: the
      § 03.1 index switched every section off and left the page empty)
  B12 a gradient clipped to text reaches its last glyph: with negative tracking the box ends before the letter does, so
      the end padding gives the tracking back (v6.0.0: the right edge of the 'e' of "the future." rendered transparent)
  B9  a vertical stepper's connector runs from the centre of one dot to the centre of the next, and the current dot keeps
      its size, also when a meta line wraps (v6.0.0: 1.7px off on the kit, 8.9px with a wrapped meta, the current dot
      shrunk from 32px to 26px)
  B14 a diagram's edge label is whole: its chip fits the box it was measured in, and the drawing holds every node, group
      and chip, at 1440, 800 and 390 (v6.3.0: in a top-down flowchart a label moved beside its edge fell outside the
      viewBox and read "defini" for "definisce"; every chip ran 16px past its foreignObject)
  B15 a diagram's arrow enters its node square to the side it lands on (v6.3.0: where top-down edges converged on one
      node, the last leg lay along the node's top and the arrowhead pointed sideways)
  B16 a diagram under reduced motion is the diagram: same drawing, same node positions as with motion, at 1440, 800 and
      390 (v6.3.0: the kill-switch's 0.01ms transition made Mermaid read each node's old box, and the nodes came out ten
      times too far apart; nothing here opened the page with reduced motion on)
  B17 a stepper goes back as it goes forward: the line and the dot pass through values between the two states in both
      directions, in a row, a column and the column of a narrow container; under reduced motion they are in place at
      once; the buttons of a flow move that flow alone, with its status, and stop at its ends; a stepper written before .stepper-num reads the same (v6.3.0: going back, everything jumped)
  B18 a modal or a drawer takes the focus when it opens, closes on Esc and gives the focus back to its button, each one
      opened as the first on a fresh page, at 1440 and 390 (v6.3.0: one headless run had reported the first modal with no
      focus and deaf to Esc; nothing here looked, so nobody could say whether it was the page)
  B19 a title in two tones that fits on one line stays on one; any other starts the accent, its last part, on a line of
      its own, and no line is mixed. Its gradient reaches every letter and nothing runs past the title, in every section at 1440 and 390 (v6.3.0:
      half the titles at 1440 turned from white to gradient in the middle of a line)
  B20 a block sits where it belongs: none holds another of its own kind, a Do and Don't holds only its Do and its Don't
      cards, all of one width in a subsection, and a subsection is a child of its section, in every section at 1440 and
      390 (v6.3.0: a closing tag one line too late drew the stepper's third pair inside its second, at half the width)

The page is opened from disk with every network request refused, as the owner opens it, and with a classic
scrollbar where a scrollbar can matter. Run it alone (exit 1 on a failure) or through review-sheet.py.
"""
import os, sys, io

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
URL = "file://" + os.path.join(ROOT, "index.html")
WIDTHS = ((1440, 1000, "desktop"), (800, 1000, "tablet"), (390, 844, "phone"))
VIZ = ("charts", "pie", "timeline", "maps", "stepper", "progress", "table", "diagrams")


def offline(ctx):
    ctx.route("**/*", lambda r: r.abort() if r.request.url.startswith(("http:", "https:")) else r.continue_())


def open_at(b, w, h, sid, scrollbars=False, reduced=False):
    ctx = b.new_context(viewport={"width": w, "height": h}, device_scale_factor=1, reduced_motion="reduce" if reduced else "no-preference")
    offline(ctx)
    pg = ctx.new_page()
    errs = []
    pg.on("pageerror", lambda e: errs.append(str(e)))
    pg.goto(URL + "#" + sid)
    pg.wait_for_timeout(2200)
    pg.evaluate("document.documentElement.style.scrollBehavior = 'auto'")   # the measure waits for no smooth scroll
    return ctx, pg, errs


END_STATE = r"""(part) => {
  const out = [], q = s => [...part.querySelectorAll(s)].filter(e => !e.closest('.kit-stage'));
  q('[data-line-draw]').forEach(p => { const o = parseFloat(p.style.strokeDashoffset || '0'); if (o > 0.5) out.push('line not drawn (dashoffset ' + o.toFixed(0) + ')'); });
  q('[data-area-fade]').forEach(a => { if (parseFloat(getComputedStyle(a).opacity) < 0.9) out.push('area under the line not shown'); });
  q('[data-baseline-clip]').forEach(r => { if (!(+r.getAttribute('width') > 0)) out.push('baseline not revealed'); });
  q('[data-bar-h]').forEach(r => { if (!(+r.getAttribute('width') > 0)) out.push('bar not grown'); });
  q('[data-bar-v]').forEach(r => { if (!(+r.getAttribute('height') > 0)) out.push('column not grown'); });
  q('[data-pie-slice]').forEach(c => { if (!c.getAttribute('d')) out.push('pie slice not drawn'); });
  q('[data-reveal],[data-fade],[data-fade-chart]').forEach(e => { if (!e.classList.contains('is-in')) out.push((e.className.baseVal ?? e.className).toString().split(' ')[0] + ' not revealed'); });
  q('.diagram').forEach(f => { if (!f.querySelector('svg .node')) out.push('diagram not drawn'); else if (f.getAttribute('data-anim') !== 'in') out.push('diagram not composed'); });
  return [...new Set(out)];
}"""

START_STATE = r"""(part) => {
  const q = s => [...part.querySelectorAll(s)].filter(e => !e.closest('.kit-stage'));
  const played = q('[data-reveal].is-in').length + q('[data-line-draw]').filter(p => p.style.strokeDashoffset === '0').length;
  return played;
}"""


def b1_animations(b, fails):
    for w, h, label in WIDTHS:
        for sid in VIZ:
            ctx, pg, errs = open_at(b, w, h, sid)
            parts = pg.evaluate("""(sid) => { const sec = document.getElementById(sid); if (!sec) return [];
              const subs = [...sec.querySelectorAll('.subsection')];
              return subs.map((s, i) => ({ i, below: s.getBoundingClientRect().top > innerHeight,
                hooks: !!s.querySelector(':is([data-line-draw],[data-area-fade],[data-bar-h],[data-bar-v],[data-pie-slice],[data-reveal],[data-fade],[data-fade-chart],.diagram):not(.kit-stage *)') })); }""", sid)
            for p in parts:   # first, before anything scrolls: a part below the fold has not played
                if p["hooks"] and p["below"]:
                    handle = pg.evaluate_handle(f"document.querySelectorAll('#{sid} .subsection')[{p['i']}]")
                    if pg.evaluate(START_STATE, handle):
                        fails.append(f"B1 {label} #{sid} part {p['i']}: played before it came into view")
            for p in parts:
                if not p["hooks"]:
                    continue
                handle = pg.evaluate_handle(f"document.querySelectorAll('#{sid} .subsection')[{p['i']}]")
                handle.evaluate("e => e.scrollIntoView({block:'center'})")
                pg.wait_for_timeout(3200)
                for f in pg.evaluate(END_STATE, handle):
                    fails.append(f"B1 {label} #{sid} part {p['i']}: {f}")
            for e in errs:
                fails.append(f"B1 {label} #{sid}: script error — {e[:120]}")
            ctx.close()


def b2_anatomy(b, fails):
    ctx, pg, _ = open_at(b, 1440, 1000, "overview")
    ids = pg.evaluate("[...document.querySelectorAll('.section')].filter(s => s.querySelector('.kit-stage')).map(s => s.id)")
    for sid in ids:
        pg.evaluate(f"location.hash = '#{sid}'")
        pg.wait_for_timeout(900)
        r = pg.evaluate("""(sid) => { const out = [];
          document.querySelectorAll('#' + sid + ' .kit-stage').forEach(k => {
            const run = k.getAnimations({subtree: true}).filter(a => a.playState === 'running' && !(a.effect && a.effect.getComputedTiming().iterations === Infinity));
            if (run.length) out.push(run.length + ' animation(s) running');
            k.querySelectorAll('*').forEach(e => { const o = parseFloat(getComputedStyle(e).opacity); if (o < 0.99 && !e.closest('[aria-hidden="true"],.skeleton,.is-done > .stepper-dot > .stepper-num,[role="tabpanel"]:not(.active):not([aria-hidden="false"])') && getComputedStyle(e).visibility !== 'hidden' && e.getBoundingClientRect().height > 0) out.push('hidden part: ' + (e.className.baseVal ?? e.className)); });
          }); return [...new Set(out)].slice(0, 4); }""", sid)
        for f in r:
            fails.append(f"B2 #{sid}: the anatomy moves — {f}")
    ctx.close()


PANELS = (
    ("select", "#select .select-trigger", ".select-menu", False),
    ("select", "#select [data-menu] > button", ".select-menu", False),
    ("time-input", "#time-input .tp-wrap .input-action", ".tp-popover", False),
    ("date-picker", "#date-picker .dp-wrap .input-action", ".dp-popover:not(.dp-range)", False),
    ("date-picker", "#date-picker [aria-label='Start date'] ~ [data-dp-trigger]", ".dp-range", False),
    ("popover", "#popover [popovertarget]", ".popover:popover-open", False),
)


def b3_overlays(b, fails):
    for w, h, label in WIDTHS:
        for sid, trig, panel, _ in PANELS:
            ctx, pg, _ = open_at(b, w, h, sid)
            t = pg.locator(trig).and_(pg.locator(":not(.kit-stage *)")).first
            try:
                t.scroll_into_view_if_needed(timeout=3000); pg.wait_for_timeout(1500); t.click(timeout=3000); pg.wait_for_timeout(500)
            except Exception as e:
                fails.append(f"B3 {label} #{sid}: could not open {trig} ({type(e).__name__})"); ctx.close(); continue
            r = pg.evaluate("""(sel) => { const m = [...document.querySelectorAll(sel)].find(x => !x.hidden && x.getBoundingClientRect().height > 0 && !x.closest('.kit-stage'));
              if (!m) return 'did not open';
              const b = m.getBoundingClientRect(), pts = [[b.left + 6, b.top + 6], [b.right - 6, b.top + 6], [b.left + 6, b.bottom - 6], [b.right - 6, b.bottom - 6], [b.left + b.width / 2, b.top + b.height / 2]];
              const bad = pts.filter(([x, y]) => x >= 0 && y >= 0 && x <= innerWidth && y <= innerHeight).filter(([x, y]) => { const h = document.elementFromPoint(x, y); return !(h && m.contains(h)); });
              if (!m.matches(':popover-open')) return 'not in the top layer';
              return bad.length ? 'covered at ' + bad.length + ' of 5 points' : ''; }""", panel)
            if r:
                fails.append(f"B3 {label} #{sid} {panel}: {r}")
            ctx.close()


def b4_dialogs(fails):
    from playwright.sync_api import sync_playwright
    with sync_playwright() as p:
        b = p.chromium.launch(ignore_default_args=["--hide-scrollbars"])   # a classic scrollbar, as on a Mac with a mouse
        for sid in ("modal", "drawer", "navigation"):
            ctx, pg, _ = open_at(b, 1440, 900, sid)
            n = pg.evaluate(f"document.querySelectorAll('#{sid} [data-modal-open]').length")
            for i in range(n):
                r = pg.evaluate("""async ([sid, i]) => {
                  const o = document.querySelectorAll('#' + sid + ' [data-modal-open]')[i]; o.scrollIntoView({block: 'center'});
                  await new Promise(r => setTimeout(r, 300));
                  const ref = document.querySelector('.topbar'), d = document.getElementById(o.getAttribute('data-modal-open'));
                  const y0 = scrollY, r0 = ref.getBoundingClientRect().right, ob = o.getBoundingClientRect();
                  o.click(); await new Promise(r => setTimeout(r, 450));
                  const out = [];
                  if (Math.abs(scrollY - y0) > 0.5) out.push('the page scrolled ' + (scrollY - y0) + 'px on open');
                  if (Math.abs(ref.getBoundingClientRect().right - r0) > 0.5) out.push('the page behind changed width on open');
                  const c0 = d.getBoundingClientRect(); d.close();
                  await new Promise(r => requestAnimationFrame(r)); await new Promise(r => requestAnimationFrame(r));
                  const c1 = d.getBoundingClientRect();
                  if (d.classList.contains('modal') && Math.abs((c1.left + c1.width / 2) - (c0.left + c0.width / 2)) > 0.5) out.push('the panel slid sideways on close');
                  await new Promise(r => setTimeout(r, 450));
                  if (Math.abs(scrollY - y0) > 0.5) out.push('the page scrolled after close');
                  return out.map(x => o.textContent.trim() + ': ' + x); }""", [sid, i])
                for f in r:
                    fails.append(f"B4 #{sid} {f}")
            ctx.close()
        b.close()


def b5_demo_links(b, fails):
    ctx, pg, _ = open_at(b, 1440, 1000, "overview")
    ids = pg.evaluate("[...document.querySelectorAll('.section')].map(s => s.id)")
    for sid in ids:
        pg.evaluate(f"location.hash = '#{sid}'"); pg.wait_for_timeout(500)
        r = pg.evaluate("""async (sid) => { const out = [];
          // a demo link that points nowhere (#) or at its own section: it must act in place. A link to another page is a link.
          const links = [...document.querySelectorAll('#' + sid + ' :is(.card, .device-preview, .modal-demo, .drawer-demo, nav.pagination, .navbar-demo-strip) a[href^="#"]')]
            .filter(a => (a.getAttribute('href') === '#' || a.getAttribute('href') === '#' + sid) && !a.closest('.kit-stage') && !a.closest('dialog') && a.getBoundingClientRect().width > 0).slice(0, 30);
          for (const a of links){
            if (!a.isConnected) continue;   // a demo that re-draws itself (Pagination) replaced it
            a.scrollIntoView({block: 'center'}); await new Promise(r => setTimeout(r, 60));
            const y = scrollY, h = location.hash; a.click(); await new Promise(r => setTimeout(r, 120));
            if (Math.abs(scrollY - y) > 1 || location.hash !== h) { out.push((a.textContent.trim() || a.getAttribute('aria-label') || a.getAttribute('href')).slice(0, 30) + ' moved the page'); history.replaceState(null, '', h); }
          } return out.slice(0, 5); }""", sid)
        for f in r:
            fails.append(f"B5 #{sid}: {f}")
    ctx.close()


def b6_elbows(b, fails):
    ctx, pg, _ = open_at(b, 1440, 1000, "diagrams")
    pg.wait_for_timeout(4000)
    r = pg.evaluate(r"""() => { const out = [], gap = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--s-4')) || 16;
      document.querySelectorAll('#diagrams .diagram svg').forEach((svg, fi) => {
        const box = el => { const b = el.getBBox(), m = el.getCTM(), s = svg.getCTM().inverse().multiply(m);
          const p0 = new DOMPoint(b.x, b.y).matrixTransform(s), p1 = new DOMPoint(b.x + b.width, b.y + b.height).matrixTransform(s);
          return { x0: p0.x, y0: p0.y, x1: p1.x, y1: p1.y }; };
        const boxes = [...svg.querySelectorAll('.cluster rect, g.node :is(rect, polygon)')].map(box);
        svg.querySelectorAll('.edgePaths path, path.flowchart-link').forEach((p, pi) => {
          const pts = []; const re = /[MLQ]\s*(-?[\d.]+)[ ,]+(-?[\d.]+)(?:\s+(-?[\d.]+)[ ,]+(-?[\d.]+))?/g; let m;
          while ((m = re.exec(p.getAttribute('d')))) pts.push({ x: +(m[3] ?? m[1]), y: +(m[4] ?? m[2]) });
          for (let i = 1; i < pts.length - 2; i++){
            const a = pts[i], c = pts[i + 1], vert = Math.abs(a.x - c.x) < 0.5, horiz = Math.abs(a.y - c.y) < 0.5;
            if (!vert && !horiz) continue;
            const k = vert ? 'x' : 'y', o = vert ? 'y' : 'x', lo = Math.min(a[o], c[o]), hi = Math.max(a[o], c[o]);
            boxes.forEach(bx => { const e0 = vert ? bx.x0 : bx.y0, e1 = vert ? bx.x1 : bx.y1, s0 = vert ? bx.y0 : bx.x0, s1 = vert ? bx.y1 : bx.x1;
              if (hi < s0 || lo > s1) return;
              if (Math.min(Math.abs(a[k] - e0), Math.abs(a[k] - e1)) < gap - 0.5) out.push('figure ' + (fi + 1) + ' edge ' + (pi + 1) + ' runs ' + Math.min(Math.abs(a[k] - e0), Math.abs(a[k] - e1)).toFixed(1) + 'px from a box line'); });
          }
        });
      }); return [...new Set(out)]; }""")
    for f in r:
        fails.append(f"B6 {f}")
    ctx.close()


def b7_centred(b, fails):
    from PIL import Image
    ctx = b.new_context(viewport={"width": 1440, "height": 1000}, device_scale_factor=2)
    offline(ctx)
    pg = ctx.new_page(); pg.goto(URL + "#select"); pg.wait_for_timeout(2000)
    for sel in ("#select select.select", "#select .select-trigger", "#input .input"):
        if sel.startswith("#input"):
            pg.evaluate("location.hash = '#input'"); pg.wait_for_timeout(600)
        el = pg.locator(sel).and_(pg.locator(":not(.kit-stage *)")).first
        try:
            el.scroll_into_view_if_needed(timeout=3000); pg.wait_for_timeout(300)
            im = Image.open(io.BytesIO(el.screenshot())).convert("L")
        except Exception:
            continue
        w, h = im.size
        rows = [y for y in range(6, h - 6) if max(im.getpixel((x, y)) for x in range(int(w * 0.04), w // 2)) > 150]
        if rows and abs(rows[0] - (h - 1 - rows[-1])) > 2:   # 1px at 1x
            fails.append(f"B7 {sel}: the value sits {abs(rows[0] - (h - 1 - rows[-1])) / 2:.1f}px off the middle")
    ctx.close()


def b8_bar_strips(b, fails):
    ctx, pg, _ = open_at(b, 1440, 1000, "navigation")
    for k, tab in (("desktop", "Desktop"), ("tablet", "Tablet"), ("mobile", "Mobile")):
        pg.evaluate("""(t) => document.querySelectorAll('#navigation :is([data-navbar-demo-scope],[data-navbar-floating-scope]) .tab').forEach(b => { if (b.textContent.startsWith(t)) b.click(); })""", tab)
        pg.wait_for_timeout(1500)
        r = pg.evaluate("""() => { const h = (s, q) => { const e = document.querySelector('#navigation ' + s + ' ' + q); return e ? Math.round(e.getBoundingClientRect().height) : -1; };
          const strip = s => h(s, '.tab-panel.active .device-preview'), page = s => h(s, '.navbar-demo-stage .device-preview');
          const f = document.querySelector('#navigation [data-navbar-floating-scope] .tab-panel.active iframe');
          const extra = f && f.contentDocument ? f.contentDocument.querySelectorAll('body > :not(header):not(style):not(script)').length : 0;
          return { ts: strip('[data-navbar-demo-scope]'), fs: strip('[data-navbar-floating-scope]'), tp: page('[data-navbar-demo-scope]'), fp: page('[data-navbar-floating-scope]'), extra }; }""")
        if k != "mobile" and abs(r["ts"] - r["fs"]) > 1:
            fails.append(f"B8 {k}: the floating bar's strip is {r['fs']}px, the top bar's {r['ts']}px")
        if abs(r["tp"] - r["fp"]) > 1:
            fails.append(f"B8 {k}: the floating bar's page is {r['fp']}px, the top bar's {r['tp']}px")
        if r["extra"]:
            fails.append(f"B8 {k}: the floating bar's strip shows page content under the bar")
    ctx.close()


STEPPER = r"""() => {
  const out = [];
  const probe = (st, tag) => {
    const steps = [...st.querySelectorAll('.stepper-step')];
    steps.forEach((s, i) => {
      const d = s.querySelector('.stepper-dot').getBoundingClientRect();
      if (s.matches('[aria-current="step"]')) {
        const want = parseFloat(getComputedStyle(st).getPropertyValue('--stp-cur')) || 32;
        const dw = s.querySelector('.stepper-dot').offsetWidth; if (Math.abs(dw - want) > 0.6) out.push(tag + ': the current dot is ' + dw.toFixed(1) + 'px, not ' + want);
      }
      if (i === steps.length - 1) return;
      const a = getComputedStyle(s, '::after'), r = s.getBoundingClientRect();
      const top = r.top + parseFloat(a.top), end = top + parseFloat(a.height);
      const nd = steps[i + 1].querySelector('.stepper-dot').getBoundingClientRect();
      const s1 = Math.abs(top - (d.top + d.height / 2)), s2 = Math.abs(end - (nd.top + nd.height / 2));
      if (s1 > 0.6 || s2 > 0.6) out.push(tag + ' step ' + (i + 1) + ': the connector is ' + Math.max(s1, s2).toFixed(1) + 'px off the dots');
    });
  };
  document.querySelectorAll('.stepper').forEach((st, k) => {
    if (getComputedStyle(st.querySelector('.stepper-list')).flexDirection !== 'column') return;
    probe(st, 'stepper ' + (k + 1));
    const c = st.cloneNode(true); st.after(c);
    c.querySelectorAll('.stepper-meta').forEach(m => m.textContent += ' · a longer line that wraps');
    probe(c, 'stepper ' + (k + 1) + ' (wrapped meta)'); c.remove();
  });
  return [...new Set(out)];
}"""


def b9_stepper(b, fails):
    for w, h, tag in ((1440, 1000, "desktop"), (390, 844, "phone")):
        ctx, pg, _ = open_at(b, w, h, "stepper")
        pg.add_style_tag(content="*{transition:none!important;animation:none!important}")
        pg.wait_for_timeout(300)
        for f in pg.evaluate(STEPPER):
            fails.append(f"B9 {tag} {f}")
        ctx.close()



def b10_downloads(b, fails):
    for w, h, tag in WIDTHS:
        ctx, pg, _ = open_at(b, w, h, "documentation")
        pg.add_style_tag(content="*{transition:none!important;animation:none!important}")
        pg.wait_for_timeout(300)
        r = pg.evaluate("""() => { const cards = [...document.querySelectorAll('.dl-card')];
          const hs = () => cards.map(c => Math.round(c.getBoundingClientRect().height));
          const a = hs();
          const over = cards.map(c => { const s = c.querySelector('.segmented'); return Math.max(s.scrollWidth - s.clientWidth, ...[...s.querySelectorAll('.segmented-item')].map(i => i.scrollWidth - i.clientWidth)); });
          cards.forEach(c => c.querySelector('[aria-controls$="-in"]').click());
          return { a, over, ids: cards.map(c => c.id) }; }""")
        pg.wait_for_timeout(200)
        after = pg.evaluate("() => [...document.querySelectorAll('.dl-card')].map(c => Math.round(c.getBoundingClientRect().height))")
        for i, cid in enumerate(r["ids"]):
            if r["over"][i] > 0:
                fails.append(f"B10 {tag} #{cid}: the control overflows by {r['over'][i]}px")
            if abs(r["a"][i] - after[i]) > 1:
                fails.append(f"B10 {tag} #{cid}: {r['a'][i]}px on How to install, {after[i]}px on What's inside")
        ctx.close()



OVERFLOW = r"""(sid) => {
  const out = [];
  const sec = document.getElementById(sid);
  if (!sec) return out;
  const CONTROLS = '.btn,.segmented-item,.segmented,.tab,.chip,.badge,.select-trigger,.nav-item,.kit-label,.swatch-tile-name,.acc-label,.dl-title,.pagination a,.pagination button,.breadcrumb a,.stepper-label';
  const name = e => (e.id ? '#' + e.id : '') + '.' + [...e.classList].slice(0, 2).join('.') + ' "' + (e.textContent || '').trim().slice(0, 30) + '"';
  sec.querySelectorAll(CONTROLS).forEach(e => {
    if (e.closest('.kit-stage,[hidden],.device-preview') || !e.offsetParent) return;
    const cs = getComputedStyle(e);
    // clipped by its own box: the text is wider than the box and the box hides it, with no ellipsis to say so
    if (cs.overflowX !== 'visible' && cs.textOverflow !== 'ellipsis' && e.scrollWidth > e.clientWidth + 1)
      out.push('clipped ' + (e.scrollWidth - e.clientWidth) + 'px: ' + name(e));
    // spills past the panel it sits in
    const host = e.matches('.segmented') ? e.closest('.card,.kit-panel') : (e.closest('.segmented') || e.closest('.card,.kit-panel'));
    // inside a scroll container (a tablist on a phone) running past the edge is the design: the user scrolls to it
    let scroller = false;
    for (let p = e.parentElement; p && p !== host; p = p.parentElement) { const o = getComputedStyle(p).overflowX; if (o === 'auto' || o === 'scroll') { scroller = true; break; } }
    if (host && host !== e && !scroller) {
      const r = e.getBoundingClientRect(), h = host.getBoundingClientRect();
      const over = Math.max(r.right - h.right, h.left - r.left);
      if (over > 1) out.push('spills ' + Math.round(over) + 'px past ' + host.className.split(' ')[0] + ': ' + name(e));
    }
  });
  return [...new Set(out)];
}"""


def b11_overflow(b, fails):
    for w, h, tag in WIDTHS:
        ctx, pg, _ = open_at(b, w, h, "documentation")
        pg.add_style_tag(content="*{transition:none!important;animation:none!important}")
        ids = pg.evaluate("() => [...document.querySelectorAll('.section')].map(s => s.id).filter(Boolean)")
        for sid in ids:
            pg.evaluate("(sid) => { document.querySelectorAll('.section').forEach(s => s.classList.remove('active')); document.getElementById(sid).classList.add('active'); }", sid)
            pg.wait_for_timeout(120)
            for f in pg.evaluate(OVERFLOW, sid):
                fails.append(f"B11 {tag} {sid}: {f}")
        ctx.close()


CLIP_TEXT = r"""() => {
  const out = new Set();
  document.querySelectorAll('.section *').forEach(e => {
    const cs = getComputedStyle(e);
    if (cs.backgroundClip !== 'text' && cs.webkitBackgroundClip !== 'text') return;
    const ls = parseFloat(cs.letterSpacing) || 0;
    if (ls >= 0 || !(e.textContent || '').trim()) return;
    if (parseFloat(cs.paddingRight) + 0.5 < -ls)
      out.add('.' + [...e.classList].join('.') + ' in .' + [...e.parentElement.classList].join('.') + ': ' + ls + 'px tracking, ' + cs.paddingRight + ' padding at the end');
  });
  return [...out];
}"""


def b12_clip_text(b, fails):
    """A gradient clipped to text paints only the element's box. With negative tracking the box ends
    before the last glyph does, and the right edge of the final letter renders transparent: the 'e'
    of "reshape the future." (v6.0.0). The end padding must give the tracking back."""
    ctx, pg, _ = open_at(b, 1440, 1000, "overview")
    ids = pg.evaluate("() => [...document.querySelectorAll('.section')].map(s => s.id).filter(Boolean)")
    seen = set()
    for sid in ids:
        pg.evaluate("(sid) => { document.querySelectorAll('.section').forEach(s => s.classList.remove('active')); document.getElementById(sid).classList.add('active'); }", sid)
        for f in pg.evaluate(CLIP_TEXT):
            if f not in seen:
                seen.add(f)
                fails.append(f"B12 {sid}: {f}")
    ctx.close()



def b13_inner_links(b, fails):
    """A link to something inside a section (the § 03.1 index points at download cards) opens that section and
    brings the element into view below the bar. Until v6.0.0 the router treated #dl-agents as a section id,
    switched every section off and left the page empty."""
    for w, h in ((1440, 900), (390, 844)):
        ctx, pg, _ = open_at(b, w, h, "overview")
        targets = pg.evaluate("""() => [...new Set([...document.querySelectorAll('.section a[href^="#"]')]
            .map(a => a.getAttribute('href').slice(1))
            .filter(id => { const el = id && document.getElementById(id); return el && !el.classList.contains('section') && el.closest('.section'); }))]""")
        for t in targets:
            pg.evaluate("(id) => { location.hash = ''; }", t)
            pg.evaluate("(id) => { const a = document.querySelector('.section a[href=\"#' + id + '\"]'); const s = a.closest('.section'); document.querySelectorAll('.section').forEach(x => x.classList.remove('active')); s.classList.add('active'); a.click(); }", t)
            pg.wait_for_timeout(500)
            r = pg.evaluate("""(id) => { const el = document.getElementById(id), top = el.getBoundingClientRect().top;
                const bar = parseFloat(getComputedStyle(document.querySelector('.main')).getPropertyValue('--topbar-h')) || 0;
                return {active: document.querySelectorAll('.section.active').length, top, bar, h: innerHeight}; }""", t)
            if not r["active"]:
                fails.append(f"B13 {w}: #{t} switched every section off")
            elif not (r["bar"] - 1 <= r["top"] <= r["h"] - 40):
                fails.append(f"B13 {w}: #{t} lands at {r['top']:.0f}px (bar {r['bar']:.0f}px, viewport {r['h']}px)")
        ctx.close()


def b14_edge_labels(b, fails):
    for w, h, name in WIDTHS:
        ctx, pg, _ = open_at(b, w, h, "diagrams")
        pg.wait_for_timeout(1500)
        r = pg.evaluate(r"""() => { const out = [], e = 0.5;
          document.querySelectorAll('#diagrams .diagram svg').forEach((svg, fi) => {
            const s = svg.getBoundingClientRect(), past = (a, b) => Math.max(b.left - a.left, a.right - b.right, b.top - a.top, a.bottom - b.bottom);
            svg.querySelectorAll('g.node, g.cluster').forEach(n => { const d = past(n.getBoundingClientRect(), s);
              if (d > e) out.push('figure ' + (fi + 1) + ': a node or group runs ' + d.toFixed(1) + 'px past the drawing'); });
            svg.querySelectorAll('g.edgeLabel foreignObject > div').forEach(div => {
              const t = div.textContent.trim(); if (!t) return;
              const c = div.getBoundingClientRect(), f = past(c, div.parentElement.getBoundingClientRect()), d = past(c, s);
              if (f > e) out.push('figure ' + (fi + 1) + ': label "' + t + '" runs ' + f.toFixed(1) + 'px past its box');
              if (d > e) out.push('figure ' + (fi + 1) + ': label "' + t + '" is cut by ' + d.toFixed(1) + 'px');
            });
          }); return out; }""")
        for f in r:
            fails.append(f"B14 {name} {f}")
        ctx.close()


def b15_arrows(b, fails):
    ctx, pg, _ = open_at(b, 1440, 1000, "diagrams")
    pg.wait_for_timeout(1500)
    r = pg.evaluate(r"""() => { const out = [];
      document.querySelectorAll('#diagrams .diagram svg').forEach((svg, fi) => {
        const box = el => { const b = el.getBBox(), s = svg.getCTM().inverse().multiply(el.getCTM());
          const p0 = new DOMPoint(b.x, b.y).matrixTransform(s), p1 = new DOMPoint(b.x + b.width, b.y + b.height).matrixTransform(s);
          return { x0: p0.x, y0: p0.y, x1: p1.x, y1: p1.y }; };
        const boxes = [...svg.querySelectorAll('g.node :is(rect, polygon)')].map(box);
        svg.querySelectorAll('.edgePaths path, path.flowchart-link').forEach((p, pi) => {
          const pts = []; const re = /[MLQ]\s*(-?[\d.]+)[ ,]+(-?[\d.]+)(?:\s+(-?[\d.]+)[ ,]+(-?[\d.]+))?/g; let m;
          while ((m = re.exec(p.getAttribute('d')))) pts.push({ x: +(m[3] ?? m[1]), y: +(m[4] ?? m[2]) });
          if (pts.length < 2) return;
          const e = pts[pts.length - 1], a = pts[pts.length - 2];
          let t = null, td = Infinity;
          boxes.forEach(bx => { const d = Math.hypot(Math.max(bx.x0 - e.x, 0, e.x - bx.x1), Math.max(bx.y0 - e.y, 0, e.y - bx.y1)); if (d < td){ td = d; t = bx; } });
          if (!t || td > 20) return;
          const inX = e.x > t.x0 + 0.5 && e.x < t.x1 - 0.5, inY = e.y > t.y0 + 0.5 && e.y < t.y1 - 0.5;
          if ((inX && !inY && Math.abs(a.y - e.y) < 0.5) || (inY && !inX && Math.abs(a.x - e.x) < 0.5))
            out.push('figure ' + (fi + 1) + ' edge ' + (pi + 1) + ' (' + (p.getAttribute('data-id') || '') + ') lands along its node\'s side');
        });
      }); return out; }""")
    for f in r:
        fails.append(f"B15 {f}")
    ctx.close()


def b16_reduced_diagrams(b, fails):
    READ = r"""() => [...document.querySelectorAll('#diagrams .diagram')].filter(f => !f.closest('.kit-stage')).map(f => {
      const svg = f.querySelector('svg'); if (!svg || !svg.viewBox.baseVal) return null;
      const v = svg.viewBox.baseVal;
      return { box: [v.width, v.height], nodes: [...svg.querySelectorAll('g.node')].map(n => { const m = /translate\(\s*(-?[\d.]+)[ ,]+(-?[\d.]+)/.exec(n.getAttribute('transform') || ''); return m ? [+m[1], +m[2]] : [0, 0]; }) }; })"""
    for w, h, name in WIDTHS:
        seen = []
        for reduced in (False, True):
            ctx, pg, _ = open_at(b, w, h, "diagrams", reduced=reduced)
            pg.wait_for_timeout(1500)
            seen.append(pg.evaluate(READ))
            ctx.close()
        moving, still = seen
        if not moving or len(moving) != len(still):
            fails.append(f"B16 {name}: {len(moving)} diagrams with motion, {len(still)} without")
        for i, (m, s) in enumerate(zip(moving, still)):
            if not m or not s or not m["nodes"]:
                fails.append(f"B16 {name} figure {i + 1}: not drawn")
                continue
            if any(abs(a - c) > 1 for a, c in zip(m["box"], s["box"])):
                fails.append(f"B16 {name} figure {i + 1}: {m['box'][0]:.0f}x{m['box'][1]:.0f} with motion, {s['box'][0]:.0f}x{s['box'][1]:.0f} with reduced motion")
            elif len(m["nodes"]) != len(s["nodes"]) or any(abs(a - c) > 1 for p, q in zip(m["nodes"], s["nodes"]) for a, c in zip(p, q)):
                fails.append(f"B16 {name} figure {i + 1}: the nodes move under reduced motion")


STEP_READ = r"""(st) => { const li = st.querySelectorAll('.stepper-step'), num = (el, p, prop) => parseFloat(getComputedStyle(el, p)[prop]);
  return [...li].map(s => { const d = s.querySelector('.stepper-dot'), n = s.querySelector('.stepper-num'), m = new DOMMatrix(getComputedStyle(s, '::before').transform);
    const col = getComputedStyle(s.parentElement).flexDirection === 'column';
    return { line: col ? m.d : m.a, dot: d.getBoundingClientRect().width, fill: num(d, '::before', 'opacity'), num: n ? num(n, null, 'opacity') : null }; }); }"""


def b17_stepper_both_ways(b, fails):
    PART = "#stepper .subsection:has([data-step-demo])"
    for w, h, name in ((1440, 1000, "desktop"), (390, 844, "phone")):
        for reduced in (False, True):
            ctx, pg, errs = open_at(b, w, h, "stepper", reduced=reduced)
            pg.evaluate(f"document.querySelector('{PART}').scrollIntoView({{block:'center'}})")
            n = pg.locator(f"{PART} [data-step-demo]").count()
            if n < 2:
                fails.append(f"B17 {name}: the forward and back demo is missing")
            # the reveal owns the motion until it ends, then leaves the stepper
            for k in range(n):
                pg.evaluate("([part, k]) => document.querySelectorAll(part + ' [data-step-demo]')[k].scrollIntoView({block:'center',behavior:'instant'})", [PART, k])
                pg.wait_for_timeout(2200)
                if pg.evaluate("([part, k]) => document.querySelectorAll(part + ' [data-step-demo]')[k].hasAttribute('data-reveal')", [PART, k]):
                    fails.append(f"B17 {name} stepper {k + 1}: the reveal never ends")
            # one flow at a time: its buttons move its own steps and its own status, and stop at its ends
            for f in pg.evaluate(r"""(part) => { const out = [], cards = [...document.querySelectorAll(part + ' [data-step-flow]')];
              const read = c => [...c.querySelectorAll('.stepper-step')].findIndex(s => s.hasAttribute('aria-current')) + '|' + c.querySelector('[role="status"]').textContent;
              cards.forEach((c, i) => { const go = d => c.querySelector('[data-step-go="' + d + '"]'), rest = () => cards.filter(x => x !== c).map(read).join(), was = rest(), name = 'card ' + (i + 1);
                go(1).click(); if (read(c) !== '2|Step 3 of 4') out.push(name + ': Continue gives ' + read(c));
                go(1).focus(); go(1).click(); if (!go(1).disabled || read(c) !== '3|Step 4 of 4') out.push(name + ': the last step does not stop');
                if (document.activeElement !== go(-1)) out.push(name + ': the focus is lost at the last step');
                go(-1).click(); go(-1).click(); go(-1).focus(); go(-1).click(); if (!go(-1).disabled || read(c) !== '0|Step 1 of 4') out.push(name + ': the first step does not stop');
                if (document.activeElement !== go(1)) out.push(name + ': the focus is lost at the first step');
                go(1).click(); if (rest() !== was) out.push(name + ': its buttons move another card'); });
              return out; }""", PART):
                fails.append(f"B17 {name}" + (" (reduced motion)" if reduced else "") + f" {f}")
            for k in range(n):
                tag = f"B17 {name} stepper {k + 1}" + (" (reduced motion)" if reduced else "")
                for go, way in ((1, "forward"), (-1, "back")):
                    # each transition the click starts is held at half of its time, so the value between the two states is
                    # read whatever the machine is doing; a property with no transition is already at its end
                    r = pg.evaluate(r"""([part, k, go, read]) => { const p = document.querySelector(part), st = p.querySelectorAll('[data-step-demo]')[k], f = eval(read);
                      const run = () => st.getAnimations({ subtree: true }).filter(t => t instanceof CSSTransition); run().forEach(t => t.finish());
                      const from = f(st); st.closest('[data-step-flow]').querySelector('[data-step-go="' + go + '"]').click(); st.offsetWidth;
                      run().forEach(t => { const c = t.effect.getComputedTiming(); t.pause(); t.currentTime = c.delay + c.duration / 2; }); const mid = f(st);
                      run().forEach(t => t.finish()); return { from, mid, to: f(st) }; }""", [PART, k, go, STEP_READ])
                    a, z = r["from"], r["to"]
                    i = next((j for j in range(len(a)) if abs(a[j]["line"] - z[j]["line"]) > 0.5), None)
                    if i is None:
                        fails.append(f"{tag}: going {way} moves no line")
                        continue
                    for key, what in (("line", "the line"), ("dot", "the dot"), ("fill", "the dot's gradient"), ("num", "the number")):
                        lo, hi = sorted((a[i][key], z[i][key]))
                        if hi - lo < 0.01:
                            fails.append(f"{tag}: going {way} does not change {what}")
                            continue
                        eps = (hi - lo) * 0.02
                        mid = lo + eps < r["mid"][i][key] < hi - eps
                        if reduced and mid:
                            fails.append(f"{tag}: going {way}, {what} still moves")
                        if not reduced and not mid:
                            fails.append(f"{tag}: going {way}, {what} jumps")
            # a stepper written before v6.3.0 (a bare number, or the icon alone) shows the same states
            old = pg.evaluate(r"""(part) => { const st = document.querySelector(part + ' [data-step-demo]'), c = st.cloneNode(true); st.after(c);
              c.querySelectorAll('.stepper-dot').forEach((d, i) => { const li = d.closest('.stepper-step'), ic = d.querySelector('.icon'); if (li.classList.contains('is-done')) d.replaceChildren(ic); else d.textContent = i + 1; });
              const look = s => [...s.querySelectorAll('.stepper-step')].map(li => { const d = li.querySelector('.stepper-dot'), r = d.getBoundingClientRect(), g = getComputedStyle(d), ic = d.querySelector('.icon'), done = li.classList.contains('is-done');
                return [r.width, r.height, g.backgroundColor, g.color, getComputedStyle(d, '::before').opacity, getComputedStyle(li, '::before').transform, done ? getComputedStyle(ic).opacity : ''].join(' '); });
              const a = look(st), z = look(c); c.remove(); return a.map((x, i) => x === z[i] ? null : 'step ' + (i + 1) + ': ' + x + ' / ' + z[i]).filter(Boolean); }""", PART)
            for f in old:
                fails.append(f"B17 {name}: the markup before v6.3.0 reads differently, {f}")
            for e in errs:
                fails.append(f"B17 {name}: script error — {e[:120]}")
            ctx.close()


def b18_dialog_focus(b, fails):
    for w, h in ((1440, 900), (390, 844)):
        for sid in ("modal", "drawer", "navigation"):
            ctx, pg, errs = open_at(b, w, h, sid)
            todo = pg.evaluate("sid => [...document.querySelectorAll('#' + sid + ' [data-modal-open]')].map((o, i) => o.checkVisibility() ? i : -1).filter(i => i >= 0)", sid)
            if sid != "navigation" and not todo:
                fails.append(f"B18 #{sid} at {w}: no button opens a dialog")
            for k, i in enumerate(todo):
                if k:   # each dialog is the first one its page opens
                    ctx.close()
                    ctx, pg, errs = open_at(b, w, h, sid)
                o = pg.locator(f"#{sid} [data-modal-open]").nth(i)
                d = pg.locator("#" + o.get_attribute("data-modal-open"))
                tag = f"B18 #{sid} at {w}, {o.inner_text().strip() or o.get_attribute('aria-label')}"
                o.click()
                pg.wait_for_timeout(500)
                if not d.evaluate("d => d.open && d.matches(':modal')"):
                    fails.append(f"{tag}: the button opens no modal dialog")
                    continue
                if not d.evaluate("d => d.contains(document.activeElement)"):
                    fails.append(f"{tag}: the focus stays outside the dialog")
                pg.keyboard.press("Escape")
                pg.wait_for_timeout(500)
                if d.evaluate("d => d.open"):
                    fails.append(f"{tag}: Esc does not close it")
                elif not o.evaluate("o => o === document.activeElement"):
                    fails.append(f"{tag}: the focus does not go back to its button")
            for e in errs:
                fails.append(f"B18 #{sid} at {w}: script error — {e[:120]}")
            ctx.close()


TWO_TONES = r"""(sid) => {
  const out = [], rects = n => { const g = document.createRange(); g.selectNodeContents(n); return [...g.getClientRects()].filter(q => q.width > 0.5); };
  let seen = 0;
  document.querySelectorAll('#' + sid + ' :is(h1,h2,h3,h4,h5,h6,[class*="-title"])').forEach(h => {
    const a = h.querySelector('.accent');
    if (!a || !a.getClientRects().length) return;
    seen++;
    const name = h.textContent.trim().replace(/\s+/g, ' '), white = [], w = document.createTreeWalker(h, NodeFilter.SHOW_TEXT);
    let past = false;
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      if (a.contains(n)) { past = true; continue; }
      if (!n.data.trim()) continue;
      if (past) out.push(name + ': text after the accent');
      white.push(...rects(n));
    }
    const tone = rects(a), mid = q => q.top + q.height / 2, same = (x, y) => Math.abs(mid(x) - mid(y)) < 0.4 * y.height;
    const all = [...white, ...tone], one = all.every(x => same(x, all[0]));
    if (!one && white.some(x => tone.some(y => same(x, y)))) out.push(name + ': white and gradient on one line of several');
    // the whole title on one line, with a plain space: if that fits, the title has no reason to break
    const c = h.cloneNode(true); c.style.cssText = 'display:block;position:absolute;visibility:hidden;width:max-content;max-width:none;white-space:nowrap';
    c.querySelector('.accent').style.cssText = 'display:inline;padding:0;margin:0'; h.after(c);
    const need = c.offsetWidth; c.remove();
    if (!one && need < h.clientWidth - 4) out.push(name + ': breaks, and fits on one line');
    if (one && tone[0].left - Math.max(...white.map(q => q.right)) < 4) out.push(name + ': no space between the two parts');
    const box = a.getBoundingClientRect();
    if (tone.some(q => q.right > box.right + 0.5 || q.left < box.left - 0.5)) out.push(name + ': a letter past the gradient');
    if (tone.some(q => q.bottom > box.bottom + 0.5)) out.push(name + ': the gradient ends above the tails of g, p and y');
    if (h.scrollWidth > h.clientWidth + 1) out.push(name + ': runs ' + (h.scrollWidth - h.clientWidth) + 'px past the title');
  });
  return { seen, out };
}"""


def b19_two_tones(b, fails):
    for w, h in ((1440, 1000), (390, 844)):
        ctx, pg, _ = open_at(b, w, h, "overview")
        pg.add_style_tag(content="*{transition:none!important;animation:none!important}")
        seen = 0
        for sid in pg.evaluate("() => [...document.querySelectorAll('.section')].map(s => s.id).filter(Boolean)"):
            pg.evaluate("(sid) => { document.querySelectorAll('.section').forEach(s => s.classList.remove('active')); document.getElementById(sid).classList.add('active'); dispatchEvent(new Event('resize')); }", sid)
            pg.wait_for_timeout(80)
            r = pg.evaluate(TWO_TONES, sid)
            seen += r["seen"]
            fails += [f"B19 #{sid} at {w}: {f}" for f in r["out"]]
        if seen < 40:
            fails.append(f"B19 at {w}: only {seen} titles in two tones were found")
        ctx.close()


# The two blocks that do hold their own kind: a drawn layout made of cards, and a plain grid, which is only a way to place.
NESTED = r"""(sid) => {
  const out = [], s = document.getElementById(sid), text = e => e.textContent.trim().replace(/\s+/g, ' ').slice(0, 40);
  s.querySelectorAll(':is(div,section,article,figure,nav,ul,ol)[class]').forEach(e => {
    const kind = e.classList[0], up = kind && e.parentElement.closest('.' + CSS.escape(kind));
    if (up && s.contains(up) && kind !== 'grid' && !up.matches('.grid-demo-card')) out.push('.' + kind + ' inside another: "' + text(e) + '"');
  });
  let seen = 0;
  const parts = [...s.querySelectorAll('.subsection')];
  parts.forEach(u => { if (u.parentElement !== s) out.push('a subsection is not a child of its section: "' + text(u) + '"'); });
  // one closing tag too many: what follows falls out of its subsection, and the next section out of the page's column
  if (parts.length) [...s.children].forEach(c => { if (c.matches('.do-dont,.grid,.card,.chart-card,.table') && c.previousElementSibling?.matches('.subsection')) out.push('.' + c.classList[0] + ' fell out of its subsection: "' + text(c) + '"'); });
  if (s.parentElement !== document.querySelector('.section').parentElement) out.push('the section is not beside the others');
  s.querySelectorAll('.do-dont').forEach(d => {
    const other = [...d.children].filter(c => !c.matches('.do,.dont'));
    if (other.length) out.push('a Do and Don\'t holds ' + other.map(c => c.tagName.toLowerCase() + '.' + c.className).join(', '));
    if (!d.querySelector(':scope > .do') || !d.querySelector(':scope > .dont')) out.push('a Do and Don\'t lacks one of the two: "' + text(d) + '"');
  });
  parts.forEach(u => {
    const w = [...u.querySelectorAll('.do-dont > :is(.do,.dont)')].map(c => c.getBoundingClientRect().width).filter(Boolean);
    seen += w.length;
    if (w.length && Math.max(...w) - Math.min(...w) > 1) out.push('Do and Don\'t cards of ' + [...new Set(w.map(Math.round))].join(' and ') + 'px in one subsection');
  });
  return { seen, out };
}"""


def b20_nesting(b, fails):
    for w, h in ((1440, 1000), (390, 844)):
        ctx, pg, _ = open_at(b, w, h, "overview")
        seen = 0
        for sid in pg.evaluate("() => [...document.querySelectorAll('.section')].map(s => s.id).filter(Boolean)"):
            pg.evaluate("(sid) => { document.querySelectorAll('.section').forEach(s => s.classList.remove('active')); document.getElementById(sid).classList.add('active'); }", sid)
            r = pg.evaluate(NESTED, sid)
            seen += r["seen"]
            fails += [f"B20 #{sid} at {w}: {f}" for f in r["out"]]
        if seen < 100:
            fails.append(f"B20 at {w}: only {seen} Do and Don't cards were found")
        ctx.close()


def run(only=None):
    from playwright.sync_api import sync_playwright
    fails = []
    with sync_playwright() as p:
        b = p.chromium.launch()
        for name, fn in (("B1", b1_animations), ("B2", b2_anatomy), ("B3", b3_overlays), ("B5", b5_demo_links), ("B6", b6_elbows), ("B7", b7_centred), ("B8", b8_bar_strips), ("B9", b9_stepper), ("B10", b10_downloads), ("B11", b11_overflow), ("B12", b12_clip_text), ("B13", b13_inner_links), ("B14", b14_edge_labels), ("B15", b15_arrows), ("B16", b16_reduced_diagrams), ("B17", b17_stepper_both_ways), ("B18", b18_dialog_focus), ("B19", b19_two_tones), ("B20", b20_nesting)):
            if not only or name in only:
                fn(b, fails)
        b.close()
    if not only or "B4" in only:
        b4_dialogs(fails)
    return fails


if __name__ == "__main__":
    only = set(sys.argv[1:]) or None
    fails = run(only)
    for f in fails:
        print("FAIL", f)
    print(f"behaviour: {len(fails)} failure(s)")
    sys.exit(1 if fails else 0)
