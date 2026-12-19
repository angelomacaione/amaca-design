'use strict';
/*
 * check_compliance — the 30-second scan of § 03.3, run by the server.
 *
 * An agent passes the code it wrote (HTML with <style> and style="", a CSS file,
 * React with className and style={{}}, Tailwind arbitrary values) and gets back
 * what is off the system, line by line, with the token that fixes it. Read-only,
 * deterministic, no model in the loop. Every value it compares against is read
 * from tokens.css and the registry of the deploy that serves it: nothing here is
 * typed by hand, so a new token or class reaches the scan with the release.
 *
 * It reports; it does not rewrite. A clean report is not a review: it cannot see
 * layout, hierarchy or whether the right component was chosen.
 */

const SPACING = /^(margin|padding)(-(top|right|bottom|left|inline|block)(-(start|end))?)?$|^(gap|row-gap|column-gap|inset|inset-(inline|block)(-(start|end))?|top|right|bottom|left)$/;
const RADIUS = /^border(-(top|bottom|start|end)-(left|right|start|end))?-radius$/;
const BORDER = /^(border(-(top|right|bottom|left|inline|block))?(-width)?|outline(-width)?)$/;
const MOTION = /^(transition|transition-(duration|delay|timing-function)|animation|animation-(duration|delay|timing-function))$/;
const EFFECT = new Set(['color', 'background', 'background-color', 'opacity', 'box-shadow', 'border-color', 'outline-color', 'fill', 'stroke', 'all']);
const KEYWORD_EASE = { 'ease': '--ease-standard', 'ease-in-out': '--ease-standard', 'ease-out': '--ease-decel', 'ease-in': '--ease-accel', 'linear': '--ease-soft' };
// roots that only Amaca uses as a class prefix; generic words (list, link, input, table, nav...) are left out on purpose
// the law (or convention) each finding enforces: the Law and Conventions tables of DESIGN.md name the rule back in
// their Check column, so the link reads from both ends (v5.3.0)
const LAW = { 'colour-literal': 'L4', 'raw-px': 'L4', 'raw-duration': 'L8', 'raw-easing': 'L8', 'spring-on-effect': 'L8',
  'loop-clock': 'L8', 'raw-delay': 'L8', 'one-primary': 'L3', 'reduced-motion': 'L7', 'class-off-registry': 'C2',
  'token-undeclared': 'L4', 'token-unknown': 'L4', 'raw-weight': 'L4', 'raw-ramp-in-component': 'C11',
  'line-breaks': 'C12', 'joined-words': 'C13' };
// a step of the obsidian ramp whose role has the same value and the same kind: a component reaches for the role (v6.1.0).
// A warning in 6.1.0, an error from 6.2.0. Fills stay out: a hover or a part is a step, not a surface.
const ROLE_TEXT = { '100': '--text', '200': '--text-secondary', '300': '--text-muted' };
const ROLE_BORDER = { '600': '--border-strong', '700': '--border', '800': '--border-subtle' };
// a weight is a --fw-* token, one per Satoshi face; 600 and 800 have no face and render one step up (v6.1.0)
const NOFACE = ' (it has no Satoshi face: the browser already draws it one step up)';
const WEIGHT_FIX = { '100': 'var(--fw-light)' + NOFACE.replace('up', 'down'), '200': 'var(--fw-light)' + NOFACE.replace('up', 'down'),
  '300': 'var(--fw-light)', '400': 'var(--fw-regular)', 'normal': 'var(--fw-regular)', '500': 'var(--fw-medium)',
  '600': 'var(--fw-bold)' + NOFACE, '700': 'var(--fw-bold)', 'bold': 'var(--fw-bold)', '800': 'var(--fw-black)' + NOFACE,
  '900': 'var(--fw-black)', 'bolder': 'a --fw-* token: a relative weight depends on the parent', 'lighter': 'a --fw-* token: a relative weight depends on the parent' };
// a length written inside a transform is a distance like a margin: it rides the spacing scale (v6.0.0)
const TRANSFORM = /^(transform|translate)$/;
const ROOTS = ['btn', 'card', 'chip', 'badge', 'acc', 'accordion', 'alert', 'avatar', 'breadcrumb', 'chart', 'chat', 'diagram', 'divider', 'dp', 'drawer', 'loader', 'modal', 'navbar', 'pagination', 'popover', 'progress', 'radio', 'segmented', 'select', 'skeleton', 'slider', 'stepper', 'swatch', 'switch', 'toast', 'tooltip', 'tp'];

function tokens(css) {
  const t = { color: {}, s: [], r: [], t: [], bw: [], d: [], ease: {}, all: new Map() };
  for (const m of css.matchAll(/--([a-z0-9-]+)\s*:\s*([^;]+);/g)) {
    const name = '--' + m[1];
    const v = m[2].trim();
    t.all.set(name, v);
    if (/^#[0-9a-f]{3,8}$/i.test(v)) (t.color[v.toUpperCase()] = t.color[v.toUpperCase()] || []).push(name);
    const px = v.match(/^(\d+(?:\.\d+)?)px$/);
    const fam = m[1].split('-')[0];
    if (px && ['s', 'r', 't', 'bw'].includes(fam) && name !== '--r-full') t[fam].push({ name, v: +px[1] });
    if (v === '0' && (name === '--s-0' || name === '--r-none')) t[fam].push({ name, v: 0 });
    const ms = v.match(/^(\d+)ms$/);
    if (ms && fam === 'd') t.d.push({ name, v: +ms[1] });
    if (fam === 'ease') t.ease[v.replace(/\s+/g, '')] = name;
  }
  return t;
}

// the scale rule: the nearest step, and at equal distance the smaller (Code conventions, On the scale, always)
function nearest(scale, v) {
  let best = null;
  for (const s of scale) {
    const d = Math.abs(s.v - v);
    if (!best || d < best.d || (d === best.d && s.v < best.s.v)) best = { s, d };
  }
  return best && best.s;
}

// v6.2.0: the snap is the scale rule for a value the agent chose. A value the user asked for is L4: ask, never snap.
const snapNote = (to, from, unit) =>
  ` (${to}${unit}; it snaps from ${from}${unit}, a visible change. If the user asked for ${from}${unit}, do not snap: ask them, L4)`;

function snapFix(scale, v, unit) {
  const n = nearest(scale, v);
  if (!n) return null;
  return n.v === v ? `var(${n.name})` : `var(${n.name})` + snapNote(n.v, v, unit);
}

// the registry's classes, plus every class its own examples use (a marker like diagram-src is
// canonical markup even when no rule styles it)
function canonicalClasses(repo) {
  const set = new Set();
  // the layout rules (state rule, v5.3.0) are canonical classes with no registry item of their own
  for (const row of String(repo.design || '').split('\n')) {
    if (/^\|[^|]+\|[^|]+\|\s*rule\s*\|/.test(row)) for (const m of row.split('|')[2].matchAll(/`\.([\w-]+)`/g)) set.add(m[1]);
  }
  for (const it of Object.values(repo.items)) {
    for (const c of (it.meta && it.meta.amaca && it.meta.amaca.classes) || []) set.add(c);
    for (const f of it.files || []) {
      if (!/\.html$/.test(f.path)) continue;
      for (const m of (f.content || '').matchAll(/class="([^"]*)"/g)) for (const c of m[1].split(/\s+/)) if (c) set.add(c);
    }
  }
  return set;
}

const kebab = (s) => s.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase());

// `--name: #hex;` defines a token: the literal is the source of the system, not a drift
function isTokenDefinition(code, idx) {
  const start = Math.max(code.lastIndexOf(';', idx - 1), code.lastIndexOf('{', idx - 1)) + 1;
  return /^\s*--[a-z0-9-]+\s*:/.test(code.slice(start, idx)); // a definition may run over several lines
}

// comments say what a value is not; blank them (same length, same newlines) before scanning
function blankComments(code) {
  const blank = (s) => s.replace(/[^\n]/g, ' ');
  return code.replace(/\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->/g, blank).replace(/(^|[^:'"])\/\/[^\n]*/g, (m, p1) => p1 + blank(m.slice(p1.length)));
}

// code shown to a reader is not the page's style: the text inside <pre> and <code> is blanked like a comment, same
// length, line numbers unchanged; the opening tag stays, so a style="" on it is still read (v6.1.0: a case study page
// scanned with 84 errors, every one inside a <pre> example)
function blankShown(code) {
  const blank = (s) => s.replace(/[^\n]/g, ' ');
  return code.replace(/(<(pre|code)\b[^>]*>)([\s\S]*?)(<\/\2>)/gi, (m, open, tag, body, close) => open + blank(body) + close);
}

// the [start, end) spans of every @media (prefers-reduced-motion: reduce) block: its 0.01ms is the
// kill-switch the system prescribes (Motion › CSS kill-switch), not a duration off the scale
function reducedMotionSpans(code) {
  const spans = [];
  for (const m of code.matchAll(/@media[^{]*prefers-reduced-motion\s*:\s*reduce[^{]*\{/g)) {
    let depth = 1, i = m.index + m[0].length;
    for (; i < code.length && depth; i++) depth += code[i] === '{' ? 1 : code[i] === '}' ? -1 : 0;
    spans.push([m.index, i]);
  }
  return spans;
}

// the [start, end) spans of every @keyframes block: a keyframe cannot read a var() (check 71), so its
// lengths are written as literals on purpose (v6.0.0)
function keyframeSpans(code) {
  const spans = [];
  for (const m of code.matchAll(/@keyframes[^{]*\{/g)) {
    let depth = 1, i = m.index + m[0].length;
    for (; i < code.length && depth; i++) depth += code[i] === '{' ? 1 : code[i] === '}' ? -1 : 0;
    spans.push([m.index, i]);
  }
  return spans;
}

// the selector of the rule a declaration sits in ('' for style="" and JSX)
function selectorAt(code, idx) {
  const open = code.lastIndexOf('{', idx);
  if (open < 0 || code.lastIndexOf('}', idx) > open) return '';
  return code.slice(Math.max(code.lastIndexOf('}', open), code.lastIndexOf('{', open - 1), code.lastIndexOf(';', open)) + 1, open).trim();
}

// The custom properties of the system that are not tokens: the theme's names, and the hooks its components read. A hook
// is optional and read with a fallback (--float-top); the few read bare are set by the page shell (--topbar-h).
function knownProps(repo) {
  if (repo._props) return repo._props;
  const names = (css) => new Set([...css.matchAll(/(?:^|[\s{;"'])(--[\w-]+)\s*:/gm)].map((m) => m[1]));
  const all = blankComments(repo.componentsCss || ''), hooks = names(all), bare = new Set();
  for (const m of all.matchAll(/var\(\s*(--[\w-]+)/g)) hooks.add(m[1]);
  for (const it of Object.values(repo.items)) for (const f of it.files || []) {
    if (!/amaca\/(?!tokens)[\w-]+\.css$/.test(f.path)) continue;
    const css = blankComments(f.content || ''), own = names(css);
    for (const m of css.matchAll(/var\(\s*(--[\w-]+)\s*(,?)/g)) if (!m[2] && !own.has(m[1])) bare.add(m[1]);
  }
  return (repo._props = { theme: names(blankComments(repo.themeCss || '')), hooks, bare });
}

// every way code gives a custom property a value: CSS, @property, style="", a JSX style object, setProperty
function declaredProps(code) {
  return new Set([...code.matchAll(/(?:^|[\s{;"'`,(\[])(--[\w-]+)["'`]?(?:\s+as\s+[\w.]+)?\]?\s*:/gm), ...code.matchAll(/@property\s+(--[\w-]+)/g),
    ...code.matchAll(/setProperty\(\s*["'`](--[\w-]+)/g)].map((m) => m[1]));
}

// a var() named in a sentence is not a value: the text right after a tag that holds words, with no brace in between
const inProse = (code, idx) => /^<\/?(p|li|h[1-6]|span|strong|em|b|i|a|td|th|dt|dd|div|small|label|figcaption|summary)\b[^<>]*>[^<>{}]*$/i.test(code.slice(Math.max(0, code.lastIndexOf('<', idx)), idx));

// what a common invented name is after; then the tokens that share a word with it, then the ones spelled like it
const MEANS = [[/^(bg|background|canvas|page|body|base)$/, ['--surface', '--surface-raised', '--surface-sunken']], [/^(fg|foreground|text|ink|copy)$/, ['--text', '--text-secondary', '--text-muted']],
  [/^(muted|subtle|dim|secondary)$/, ['--text-muted', '--text-secondary']], [/^(border|line|stroke|divider|outline)$/, ['--border', '--border-subtle', '--border-strong']],
  [/^(accent|brand|primary|magenta)$/, ['--primary-500', '--primary-400']], [/^(panel|card|surface)$/, ['--surface-raised', '--surface']],
  [/^(radius|rounded|corner)$/, ['--r-md', '--r-lg', '--r-full']], [/^(space|spacing|gap|gutter|pad|padding)$/, ['--s-4', '--s-6', '--s-2']],
  [/^(shadow|elevation)$/, ['--sh-1', '--sh-2', '--sh-3']], [/^(duration|speed)$/, ['--d-quick', '--d-base', '--d-slow']], [/^(error|destructive)$/, ['--danger']]];
function nearTokens(T, name) {
  const all = [...T.all.keys()], words = name.slice(2).toLowerCase().split(/[-_]/).filter(Boolean);
  const out = [];
  for (const w of words) for (const [re, to] of MEANS) if (re.test(w)) out.push(...to);
  if (!out.length) out.push(...all.filter((n) => n.slice(2).split('-').some((p) => p.length > 2 && words.includes(p))));
  if (!out.length) {
    const pairs = (s) => { const r = []; for (let i = 0; i < s.length - 1; i++) r.push(s.slice(i, i + 2)); return r; };
    const a = pairs(name), like = (n) => { const b = pairs(n); return 2 * a.filter((x) => b.includes(x)).length / (a.length + b.length); };
    out.push(...all.slice().sort((x, y) => like(y) - like(x)));
  }
  return [...new Set(out)].filter((n) => T.all.has(n)).slice(0, 3);
}

// v6.3.0 — two inline elements with text that touch in the source: one word for a screen reader, a copy and a search,
// however far apart a gap draws them ("MCP di Amaca42,3k"). Returns [{ idx, left, right }]. One pass, no tree: each open
// element keeps the two ends of its text and the sibling that closed right before.
const INLINE = /^(span|b|strong|em|i|a|code|small|kbd|mark|label|abbr|time|q|cite|button|sub|sup|s|u)$/;
const VOID = /^(br|img|input|hr|wbr|meta|link|col|source|path|area|embed|track|base)$/;
const SPACES = /&(nbsp|ensp|emsp|thinsp|#160|#x0*a0);/gi;
const MARKS = { middot: '·', mdash: '—', ndash: '–', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', laquo: '«', raquo: '»', quot: '"', apos: "'" };
// a unit, whole, after a digit: "42 stations" is two words, "4kg" is one figure. Case counts: "A day" is not amperes
const UNIT = new RegExp('^(' + ['[%‰€$£°×Ω]|°[CF]',
  'px|r?em|ch|fr|vw|vh|vmin|vmax|[dsl]v[wh]|cq[wh]|pt|dpi|ppi|dpr|fps|[kMGT]?[Bb]ps|[kKMGTP]i?[Bb]|[kMGT]?bit',
  '[nµμm]?s|sec|mins?|hrs?|h|[kMG]?Hz|bpm|rpm|[kMG]Wh?|Wh?|mWh?|[mk]?V|m?Ah|mA|[mk]?Ω|dB|lm|lx|[kM]?J|kcal|[hkM]?Pa|[kM]?N|ppm',
  '[kKcCdmµμn]?m[²³]?|[kmµμ]?g|t|lbs?|oz|[mcdh]?[lL]|gal|ft|yd|mi|mph|kph',
  '[kKMBxX]|bn|mln|mld|mrd|Mio|st|nd|rd|th'].join('|') + ')(?![\\p{L}\\p{N}])', 'u');
const OPENS = /[(\[{\/“«‘'"#@~+·–—-]$/, CLOSES = /^[)\]}.,;:!?…”»’'"\/·–—-]/;
const TAGS = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][\w.-]*)((?:"[^"]*"|'[^']*'|\{(?:[^{}]|\{[^{}]*\})*\}|[^>"'{])*)>|[^<]+|</g;
function joinedWords(source, canonical) {
  const out = [], EDGE = 64;
  const node = (tag, attr, idx) => ({ tag, attr, idx, head: '', tail: '', prev: null });
  const stack = [node('', '', 0)];
  const take = (n, head, tail) => { if (n.head.length < EDGE) n.head = (n.head + head).slice(0, EDGE); n.tail = (n.tail + tail).slice(-EDGE); };
  const part = (n) => ((/\bclass(?:Name)?\s*=\s*\{?["'`]([^"'`]*)/.exec(n.attr) || [])[1] || '').split(/\s+/).some((c) => canonical.has(c));
  const hidden = (n) => /\baria-hidden(?!\s*=\s*["'{]*false)/.test(n.attr);
  const control = (n) => /^(button|a|label)$/.test(n.tag);
  const close = () => {
    const b = stack.pop(), up = stack[stack.length - 1], a = up.prev;
    if (a && INLINE.test(b.tag) && /\S/.test(a.tail) && /\S/.test(b.head) && !/\s$/.test(a.tail) && !/^\s/.test(b.head)
      && !stack.some((n) => n.tag === 'pre' || n.tag === 'code') && !hidden(a) && !hidden(b) && !(control(a) && control(b))
      && !OPENS.test(a.tail) && !CLOSES.test(b.head) && !(/\d$/.test(a.tail) && UNIT.test(b.head))
      && !/^su[bp]$/.test(a.tag) && !/^su[bp]$/.test(b.tag) && !(part(a) && part(b)) && !part(up)) {
      out.push({ idx: b.idx, left: a.tail.trim().slice(-24), right: b.head.trim().slice(0, 24) });
    }
    take(up, b.head, b.tail);
    up.prev = INLINE.test(b.tag) ? b : null;
  };
  const re = new RegExp(TAGS);
  for (let m; (m = re.exec(source));) {
    const top = stack[stack.length - 1];
    if (m[0].startsWith('<!--')) continue;
    if (!m[2]) {
      const t = m[0].replace(SPACES, ' ').replace(/&([a-z]+);/gi, (x, n) => MARKS[n.toLowerCase()] || x);
      take(top, t.slice(0, EDGE), t.slice(-EDGE)); top.prev = null; continue;
    }
    const tag = m[2].toLowerCase();
    if (m[1]) {
      let i = stack.length - 1;
      while (i > 0 && stack[i].tag !== tag) i--;
      if (i > 0) while (stack.length > i) close();
    } else if (/^(script|style|svg|template)$/.test(tag) && !/\/$/.test(m[3])) {
      const end = source.slice(re.lastIndex).search(new RegExp('</' + tag + '\\s*>', 'i'));
      re.lastIndex = end < 0 ? source.length : re.lastIndex + end + source.slice(re.lastIndex + end).indexOf('>') + 1;
      top.prev = null;
    } else if (VOID.test(tag) || /\/$/.test(m[3])) top.prev = null;
    else stack.push(node(tag, m[3], m.index));
  }
  return out;
}

// ---- line breaks: where the two declarations land (v6.3.0). A rule that reaches no title, or no running text, does not
// count; whatever cannot be read here (a class only a script puts on, a value in a variable) is given the benefit of the doubt.
const splitTop = (text, sep) => { // split on a separator outside (), [] and quotes
  const out = ['']; let depth = 0, quote = '';
  for (const ch of text) {
    if (quote) { if (ch === quote) quote = ''; } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(' || ch === '[') depth++; else if (ch === ')' || ch === ']') depth--;
    if (!quote && depth === 0 && sep.includes(ch)) out.push(''); else out[out.length - 1] += ch;
  }
  return out.map((x) => x.trim()).filter(Boolean);
};

// the selector of every rule that gives text-wrap the value; an at-rule is looked through, & is its parent
function wrapSelectors(css, value) {
  const says = new RegExp('^(text-wrap(-style)?\\s*:.*(\\b' + value + '\\b|var\\()|@apply\\b.*\\btext-' + value + '\\b)', 's');
  const out = [], stack = []; let buf = '', depth = 0;
  const end = () => { if (stack.length && says.test(buf.trim())) out.push(stack[stack.length - 1]); buf = ''; };
  for (const ch of css) {
    if (ch === '(') depth++; else if (ch === ')' && depth) depth--;
    if (ch === '{' && !depth) {
      const up = stack[stack.length - 1] || '', own = buf.replace(/^[\s`{]+/, '').trim();
      stack.push(own.startsWith('@') || !own ? up : own.includes('&') ? own.split('&').join(':is(' + (up || '*') + ')') : own); buf = '';
    } else if (ch === '}' && !depth) { end(); stack.pop(); } else if (ch === ';' && !depth) end();
    else buf += ch;
  }
  return out.flatMap((x) => splitTop(x, ','));
}

// what a selector selects: the last compound, its states and attributes left aside, read as a test on an element
function subject(selector) {
  const last = splitTop(selector, ' \t\n\r\f>+~').pop() || '', groups = []; let rest = '', i = 0;
  if (/::/.test(last)) return { tag: '', cls: [], id: '', groups: [], test: () => false }; // a pseudo-element is not the text
  while (i < last.length) {
    const m = /^(:[\w-]+)?([([])/.exec(last.slice(i));
    if (!m) { rest += last[i++]; continue; }
    let j = i + m[0].length, d = 1; const from = j;
    for (; j < last.length && d; j++) d += '(['.includes(last[j]) ? 1 : ')]'.includes(last[j]) ? -1 : 0;
    if (/^:(is|where|matches)$/.test(m[1] || '')) groups.push(splitTop(last.slice(from, j - 1), ',').map(subject));
    i = j;
  }
  const root = /:root\b/.test(rest); rest = rest.replace(/:[\w-]+/g, '');
  const tag = root ? 'html' : ((/^[a-zA-Z][\w-]*/.exec(rest) || [''])[0]).toLowerCase();
  const cls = [...rest.matchAll(/\.([\w-]+)/g)].map((m) => m[1]), id = (/#([\w-]+)/.exec(rest) || [])[1] || '';
  return { tag, cls, id, groups, test: (n) => (!tag || n.tag === tag) && cls.every((c) => n.words.has(c)) && (!id || n.words.has(id)) && groups.every((g) => g.some((x) => x.test(n))) };
}
const flat = (x) => [x, ...x.groups.flat().flatMap(flat)];

// every element of the code with the words of its tag (classes, id, className expressions) and the elements around it
function elements(source) {
  const out = [], stack = [], re = new RegExp(TAGS);
  for (let m; (m = re.exec(source));) {
    if (!m[2]) continue;
    const tag = m[2].toLowerCase();
    if (m[1]) { const i = stack.map((n) => n.tag).lastIndexOf(tag); if (i >= 0) stack.length = i; continue; }
    if (/^(script|style|template)$/.test(tag) && !/\/$/.test(m[3])) {
      const end = source.slice(re.lastIndex).search(new RegExp('</' + tag + '\\s*>', 'i'));
      re.lastIndex = end < 0 ? source.length : re.lastIndex + end; continue;
    }
    const n = { tag, attr: m[3], words: new Set(m[3].split(/[\s"'`{}(),?:=]+/)), up: stack[stack.length - 1] || null };
    out.push(n);
    if (!VOID.test(tag) && !/\/$/.test(m[3])) stack.push(n);
  }
  return out;
}

const TITLES = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'];
// [value, the elements it is for, the ones that do not stand for them while those are on the page]
const WRAPS = [['balance', TITLES, []], ['pretty', ['p', 'li', 'dd', 'blockquote', 'td'], ['figcaption']]];
function wrapReaches(source, css, value, wanted) {
  const els = elements(source), bare = source.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ');
  const onPage = (tags) => tags.filter((t) => new RegExp('<' + t + '(?![\\w-])', 'i').test(bare)); // in the markup or in a script's string
  const there = onPage(wanted);
  const inMarkup = els.filter((n) => there.includes(n.tag));
  const around = (n, test) => { for (; n; n = n.up) if (test(n)) return true; return false; }; // text-wrap inherits
  const own = new RegExp('(^|[\\s"\'`:])text-' + value + '(?![\\w-])|text-wrap(-style)?\\s*:[^;"]*\\b' + value + '\\b|textWrap(Style)?\\s*:\\s*["\'`][^"\'`]*\\b' + value + '\\b');
  const child = new RegExp('\\[[^\\]]*(?<![a-zA-Z0-9-])(' + wanted.join('|') + ')(?![\\w-])[^\\]]*\\]:text-' + value + '(?![\\w-])');
  const selectors = wrapSelectors(css, value);
  if (!selectors.length && !own.test(bare)) return false;
  if (!there.length) return true; // no such element to look at: the declaration is all there is to ask
  // a variant like [&_h2]:text-balance speaks for the elements it names, not for the one that carries it
  if (els.some((n) => child.test(n.attr) || (own.test(n.attr.replace(/\S*\]:text-\w+/g, ' ')) && inMarkup.some((x) => around(x, (y) => y === n))))) return true;
  if (!inMarkup.length && own.test(bare)) return true; // titles and classes both written by a script
  return selectors.some((sel) => {
    const s = subject(sel), parts = flat(s);
    if (parts.some((p) => p.tag === 'html' || p.tag === 'body') || inMarkup.some((n) => around(n, s.test))) return true;
    if (parts.some((p) => there.includes(p.tag) && !p.cls.length) && !inMarkup.some((n) => parts.some((p) => p.tag === n.tag))) return true; // a tag only a script writes
    return parts.some((p) => p.cls.concat(p.id || []).some((c) => !els.some((n) => n.words.has(c)) && new RegExp('(?<![\\w-])' + c + '(?![\\w-])').test(bare)));
  });
}

// the classes the inventory of § 3.0 names, the site-only rows included: their parts are laid out by their component. A
// family (`.chat-*`) is a prefix; a state (.is-done) is nobody's part. DESIGN.md alone, because the skill's own verifier
// reads the same rows from the copy in its bundle and must answer the same.
function inventoryClasses(design) {
  const names = new Set(), families = [];
  for (const row of String(design || '').matchAll(/^\|[^|\n]+\|([^|\n]+)\|\s*(?:canonical|css-only|site-only|rule)\s*\|/gm)) {
    for (const m of row[1].matchAll(/`\.([\w-]+)(\*?)`/g)) if (m[2]) families.push(m[1]); else if (!/^(is|has)-/.test(m[1])) names.add(m[1]);
  }
  return { has: (c) => names.has(c) || families.some((f) => c.startsWith(f)) };
}

function check(repo, source) {
  const code = blankShown(blankComments(String(source || '')));
  const calm = reducedMotionSpans(code);
  const inCalm = (idx) => calm.some(([a, b]) => idx >= a && idx < b);
  const frames = keyframeSpans(code);
  const inFrames = (idx) => frames.some(([a, b]) => idx >= a && idx < b);
  const T = repo._tok || (repo._tok = tokens(repo.tokensCss));
  const classes = repo._cls || (repo._cls = canonicalClasses(repo));
  const starts = [0];
  for (let i = 0; i < code.length; i++) if (code[i] === '\n') starts.push(i + 1);
  const lineOf = (idx) => { let lo = 0, hi = starts.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (starts[m] <= idx) lo = m; else hi = m - 1; } return lo + 1; };
  const out = [];
  const seen = new Set();
  const add = (idx, severity, rule, found, fix, cite) => {
    const line = lineOf(idx);
    const key = `${line}|${rule}|${found}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ line, severity, rule, found, fix, cite, law: LAW[rule] || null });
  };

  // 1 — colour literals, anywhere a value can sit (not an href or an id)
  for (const m of code.matchAll(/(^|[\s:(,'"=])(#[0-9a-fA-F]{8}|#[0-9a-fA-F]{6}|#[0-9a-fA-F]{3,4})(?=$|[\s;,)\]'"!}])/g)) {
    const idx = m.index + m[1].length;
    if (isTokenDefinition(code, idx)) continue;
    const before = code.slice(Math.max(0, idx - 12), idx);
    if (/(href|xlink:href|id|for|aria-[a-z]+)=["']?$/.test(before)) continue;
    const hex = m[2].toUpperCase();
    const names = T.color[hex];
    add(idx, 'error', 'colour-literal', m[2], names ? `var(${names[0]})` : 'no token has this value: pick one from get_tokens (primary, obsidian, secondary, tertiary, the semantic four)', 'Colors › Color · brand (Magenta primary)');
  }
  for (const m of code.matchAll(/\b(rgba?|hsla?)\(/g)) {
    if (isTokenDefinition(code, m.index)) continue;
    add(m.index, 'error', 'colour-literal', m[0] + '…)', 'a token, or a token times a tint: color-mix(in srgb, var(--hue) calc(var(--tint-fill) * 100%), transparent)', 'Shapes › Tints and opacity');
  }

  // 2 — declarations: CSS (kebab, in a file, <style> or style="") and JSX style objects (camelCase)
  const decls = [];
  for (const m of code.matchAll(/(^|[\s{;"'])([a-z][a-z-]*)\s*:\s*([^;{}"]+?)\s*(?=;|}|"|$)/gm)) decls.push({ idx: m.index + m[1].length, prop: m[2], value: m[3] });
  for (const m of code.matchAll(/(^|[\s{,])([a-z]+[A-Z][A-Za-z]*|margin|padding|gap|top|left|right|bottom|transition|animation|opacity)\s*:\s*(?:'([^']*)'|"([^"]*)"|(\d+(?:\.\d+)?)(?=\s*[,}\n]))/gm)) {
    const value = m[3] !== undefined ? m[3] : m[4] !== undefined ? m[4] : m[5] + 'px';
    decls.push({ idx: m.index + m[1].length, prop: kebab(m[2]), value });
  }
  let motion = null;
  for (const d of decls) {
    const v = d.value;
    const pxs = [...v.matchAll(/(-?\d+(?:\.\d+)?)px\b/g)].map((x) => Math.abs(+x[1]));
    let fam = null, unitScale = null;
    if (SPACING.test(d.prop)) { fam = 'spacing'; unitScale = T.s; }
    else if (RADIUS.test(d.prop)) { fam = 'radius'; unitScale = T.r; }
    else if (d.prop === 'font-size') { fam = 'type'; unitScale = T.t; }
    else if (BORDER.test(d.prop)) { fam = 'border width'; unitScale = T.bw; }
    else if (TRANSFORM.test(d.prop) && !inFrames(d.idx)) { fam = 'spacing'; unitScale = T.s; }
    // the skip link is parked above the viewport at top: -100px, a composition offset (Skip link)
    const parked = d.prop === 'top' && /^\s*-100px\s*(!important)?\s*$/.test(v) && /\.skip-link\b/.test(selectorAt(code, d.idx));
    if (fam && !parked) {
      for (const n of pxs) {
        if (n === 0) continue;
        if (fam === 'radius' && n >= 999) { add(d.idx, 'error', 'raw-px', `${d.prop}: ${n}px`, 'var(--r-full)', 'Shapes › Radius'); continue; }
        if (fam === 'border width' && n > 2) continue; // a 3px+ border is not on the border-width scale; leave it to review
        if (fam === 'radius' && n < 2) { add(d.idx, 'warning', 'raw-px', `${d.prop}: ${n}px`, 'a sub-2px radius is legal only on the closed hairline list (Shapes); otherwise var(--r-xs)', 'Shapes › Radius'); continue; }
        add(d.idx, 'error', 'raw-px', `${d.prop}: ${n}px`, snapFix(unitScale, n, 'px'), fam === 'type' ? 'Typography' : fam === 'radius' ? 'Shapes › Radius' : fam === 'spacing' ? 'Layout › Spacing' : 'Shapes › Border width');
      }
    }
    {
      const roles = /^(color|caret-color)$/.test(d.prop) ? ROLE_TEXT : /^(border|outline)(-(top|right|bottom|left|inline|block))?(-color)?$/.test(d.prop) ? ROLE_BORDER : null;
      if (roles) for (const x of v.matchAll(/var\(--obsidian-(\d+)\)/g)) {
        if (roles[x[1]]) add(d.idx, 'error', 'raw-ramp-in-component', `${d.prop}: ${x[0]}`, `var(${roles[x[1]]}): same value, named for what it does`, 'Colors › Color · semantic (v5.0.0)');
      }
    }
    // read at its end: before the first rule of a page the selector also holds the <style> tag
    if (d.prop === 'font-weight' && !/@font-face$/i.test(selectorAt(code, d.idx))) {
      const w = v.trim().replace(/\s*!important$/, '').replace(/px$/, '');
      if (WEIGHT_FIX[w]) add(d.idx, 'error', 'raw-weight', `font-weight: ${w}`, WEIGHT_FIX[w], 'Typography');
    }
    if (MOTION.test(d.prop) && !/^\s*none\s*$/.test(v)) {
      motion = motion || d;
      const isAnim = /^animation/.test(d.prop);
      const loop = isAnim && /\binfinite\b/.test(v);
      for (const item of v.split(',')) {
        // in a shorthand the first time is the duration, the second the delay; a token counts as a time
        const times = [...item.matchAll(/var\(--d-[a-z]+\)|(\d*\.?\d+)(ms|s)\b/g)];
        times.forEach((x, i) => {
          if (!x[1]) return; // var(--d-*): on the scale
          const ms = x[2] === 's' ? Math.round(parseFloat(x[1]) * 1000) : +x[1];
          const delay = /delay$/.test(d.prop) || (i === 1 && /^(transition|animation)$/.test(d.prop));
          if (ms < 1 && inCalm(d.idx)) return; // the kill-switch's 0.01ms (or 0s)
          // visibility is discrete: `visibility 0s` with a token delay hides a drawer after its slide (v6.0.0)
          if (ms === 0 && i === 0 && /^\s*visibility\b/.test(item)) return;
          if (loop) add(d.idx, 'warning', 'loop-clock', `${d.prop}: ${x[0]} … infinite`, 'a continuous loop runs on its own clock, legal only with its row in the motion index (§ 06.4); otherwise an --d-* token', 'Motion › Continuous loops');
          else if (delay) add(d.idx, 'warning', 'raw-delay', `${d.prop}: ${x[0]} (delay)`, 'a delay literal is legal only where the motion index ratifies it; otherwise compose it from tokens, e.g. calc(var(--d-instant) * 2)', 'Motion › Motion index');
          else add(d.idx, 'error', 'raw-duration', `${d.prop}: ${x[0]}`, snapFix(T.d, ms, 'ms'), 'Motion › Six durations, five easings');
        });
      }
      for (const x of v.matchAll(/cubic-bezier\([^)]*\)/g)) {
        const name = T.ease[x[0].replace(/\s+/g, '')];
        add(d.idx, 'error', 'raw-easing', x[0], name ? `var(${name})` : 'off the curve set: one of --ease-standard, --ease-decel, --ease-soft, --ease-accel, --ease-spring', 'Motion › Six durations, five easings');
      }
      for (const x of v.matchAll(/(^|[\s,:])(ease-in-out|ease-out|ease-in|ease|linear)(?=$|[\s,])/g)) {
        if (x[2] === 'linear' && isAnim) continue; // mechanical loops ride linear (§ 06.4)
        add(d.idx, 'error', 'raw-easing', x[2], `var(${KEYWORD_EASE[x[2]]})`, 'Motion › Six durations, five easings');
      }
      if (/^(transition|animation)$/.test(d.prop)) {
        for (const item of v.split(',')) {
          const prop = item.trim().split(/\s+/)[0];
          if (/--ease-spring/.test(item) && EFFECT.has(prop)) {
            add(d.idx, 'error', 'spring-on-effect', item.trim(), 'a no-overshoot curve on effect properties: --ease-standard (user-triggered) or --ease-decel (system-triggered); --ease-spring only on transform, position, size', 'Motion › Spatial vs Effects');
          }
        }
      }
    }
  }

  // 2b — tokens (v6.0.0, found on a talk deck): a var() of an Amaca name that does not exist, and a page that
  // declares the tokens it uses but forgets one. An undefined var() drops the whole declaration in silence:
  // the deck's numbers appeared at once because --d-slow was missing from its :root.
  const families = new Set([...T.all.keys()].map((n) => n.slice(2).split('-')[0]));
  const declared = declaredProps(code);
  const props = knownProps(repo);
  const ownsTokens = [...declared].some((n) => T.all.has(n));
  const page = /<!doctype|<html[\s>]/i.test(code);
  const linked = /tokens\.css|amaca-design|@amaca|amaca\.design/.test(code);
  let firstMissing = null;
  for (const m of code.matchAll(/var\(\s*(--[\w-]+)\s*(,?)/g)) {
    const name = m[1];
    if (declared.has(name)) continue;
    if (!T.all.has(name)) {
      if (props.theme.has(name) || props.bare.has(name) || (m[2] && props.hooks.has(name)) || inProse(code, m.index)) continue;
      if (!name.slice(2).includes('-') || !families.has(name.slice(2).split('-')[0])) { // v6.3.0: --bg passed in silence
        add(m.index, 'error', 'token-unknown', name, `not an Amaca token, and this code does not declare it; the nearest are ${nearTokens(T, name).join(', ')}. If it is your project's own variable, pass the code that declares it too`, 'Code conventions');
        continue;
      }
      const fam = name.slice(2).split('-')[0];
      const near = [...T.all.keys()].filter((n) => n.slice(2).split('-')[0] === fam);
      add(m.index, 'error', 'token-unknown', name, `not an Amaca token; the ${fam} family has ${near.slice(0, 12).join(', ')}${near.length > 12 ? '…' : ''}`, 'Code conventions');
      continue;
    }
    if (!name.slice(2).includes('-')) continue;
    if (ownsTokens) add(m.index, 'error', 'token-undeclared', name, `declare it with the others: ${name}: ${T.all.get(name)}; (an undefined var() drops the whole declaration)`, 'Code conventions');
    else if (page && !linked && firstMissing === null) firstMissing = m.index;
  }
  if (firstMissing !== null) add(firstMissing, 'warning', 'token-undeclared', 'a page that uses Amaca tokens and neither loads tokens.css nor declares them', 'link tokens.css (get_install) or declare the tokens it uses in :root (get_tokens)', 'Code conventions');

  // 3 — classes: Tailwind arbitrary values, Amaca-looking classes off the registry, the one primary
  let primaries = 0, firstPrimary = -1, twMotion = null;
  for (const m of code.matchAll(/\b(?:class|className)\s*=\s*(?:"([^"]*)"|'([^']*)'|\{\s*["'`]([^"'`]*)["'`]\s*\})/g)) {
    const list = (m[1] || m[2] || m[3] || '');
    const base = m.index;
    for (const raw of list.split(/\s+/).filter(Boolean)) {
      const cls = raw.split(':').pop();
      if (cls === 'btn-primary') { primaries++; if (firstPrimary < 0) firstPrimary = base; }
      if (/^(transition|animate-)/.test(cls)) twMotion = twMotion === null ? base : twMotion;
      const arb = cls.match(/^-?([a-z-]+?)-\[(.+)\]$/);
      if (arb) {
        const [, util, val] = arb;
        const hex = val.match(/^#[0-9a-fA-F]{3,8}$/);
        const px = val.match(/^(\d+(?:\.\d+)?)px$/);
        const ms = val.match(/^(\d+)ms$/);
        if (hex) { const n = T.color[val.toUpperCase()]; add(base, 'error', 'colour-literal', raw, n ? `${util}-${n[0].slice(2)}` : 'no token has this value', 'React · Tailwind v4 @theme'); }
        else if (px) {
          const n = +px[1];
          const isR = /^rounded/.test(util), isT = util === 'text', isB = /^border/.test(util);
          const tok = nearest(isR ? T.r : isT ? T.t : isB ? T.bw : T.s, n);
          if (tok) {
            const step = tok.name.replace(/^--[a-z]+-/, '');
            const utilFix = isB ? (tok.v === 1 ? 'border' : 'border-2') : `${util}-${step}`;
            add(base, 'error', 'raw-px', raw, utilFix + (tok.v === n ? '' : snapNote(tok.v, n, 'px')), 'React · Tailwind v4 @theme');
          }
        } else if (ms) {
          const tok = nearest(T.d, +ms[1]);
          add(base, 'error', 'raw-duration', raw, `${util}-(${tok.name})` + (tok.v === +ms[1] ? '' : snapNote(tok.v, ms[1], 'ms')), 'Motion › Six durations, five easings');
        }
        else if (/cubic-bezier/.test(val)) add(base, 'error', 'raw-easing', raw, 'an --ease-* token', 'Motion › Six durations, five easings');
        continue;
      }
      if (/^(is|has)-/.test(cls) || classes.has(cls)) continue;
      const root = cls.split('-')[0];
      if (ROOTS.includes(root) && cls.includes('-')) {
        add(base, 'warning', 'class-off-registry', cls, `not an Amaca class. If you wrote it to carry a look or a variant the system lacks, remove it and ask the user (resolve_request): never add a class of your own to a component. The canonical classes are in get_component ${root === 'btn' ? 'button' : root}. If it is your project's own class, ignore this`, '§ 3.0 Component registry');
      }
    }
  }
  if (primaries > 1) add(firstPrimary, 'warning', 'one-primary', `.btn-primary × ${primaries}`, 'one .btn-primary per screen; the rest recede (secondary, ghost, outline)', 'Button');

  // 4 — motion without its reduced-motion override
  const anyMotion = motion ? motion.idx : twMotion;
  const killSwitch = /prefers-reduced-motion|motion-reduce:|motion-safe:/.test(code);
  if (anyMotion !== null && anyMotion !== undefined && !killSwitch) {
    add(anyMotion, 'warning', 'reduced-motion', 'transition or animation with no prefers-reduced-motion override', 'components.css carries the global kill-switch (durations to 0.01ms); a component with a transform, a fade-in or an orchestrated animation also sets its own transitions to none inside @media (prefers-reduced-motion: reduce), or motion-reduce: in Tailwind', 'Motion › Spatial vs Effects; Accessibility');
  }

  // 5 — how lines break (v6.3.0): tokens.css says it for every page that loads it; a page with its own :root says it too
  const sheet = [...code.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)];
  const root = sheet.map((m) => ({ m, at: m[0].search(/:root\b[^{}]*\{[^}]*--[\w-]+\s*:/) })).find((x) => x.at >= 0);
  const loads = /<link\b[^>]*tokens\.css|@import[^;]*(tokens\.css|@amaca|amaca\.design)/i.test(code);
  if (root && !loads && /<(body|main|section|article|div|h[1-6]|p|li|td)\b/i.test(code)) {
    const css = sheet.map((m) => m[1]).join('\n');
    const missing = WRAPS.filter(([v, tags, last]) => !wrapReaches(code, css, v, tags.some((t) => new RegExp('<' + t + '(?![\\w-])', 'i').test(code)) ? tags : tags.concat(last)))
      .map(([v, tags, last]) => [v, `${tags.slice(0, v === 'pretty' ? 4 : 6).concat(last, v === 'pretty' ? 'td' : []).join(',')}{text-wrap:${v}}`]);
    if (missing.length) add(root.m.index + root.at, 'error', 'line-breaks', `a page with its own :root and no text-wrap: ${missing.map(([v]) => v + (v === 'balance' ? ' on its titles' : ' on its text')).join(', or ')}`, `add ${missing.map(([, css]) => css).join(' ')} to its base styles, or load tokens.css, which has them: a word alone on the last line is a defect`, 'Typography › Line breaks');
  }

  // 6 — words that only the layout keeps apart (v6.3.0); read from the source: a comment between two elements separates nothing
  if (!repo._inventory) repo._inventory = inventoryClasses(repo.design);
  for (const j of joinedWords(String(source || ''), repo._inventory)) {
    add(j.idx, 'warning', 'joined-words', `${j.left}|${j.right}`, 'two words with nothing between them in the source: read aloud, copied or searched they are one. Put a space between the two elements; a gap or a margin separates them only for the eye', 'Code conventions › HTML');
  }

  out.sort((a, b) => a.line - b.line);
  const errors = out.filter((f) => f.severity === 'error').length;
  return {
    version: repo.version,
    summary: { errors, warnings: out.length - errors, lines: starts.length },
    findings: out,
    note: out.length ? 'Fix the errors with the token named, then run the check again.' : 'No finding. A clean scan is not a review: it cannot see layout, hierarchy or the choice of component.',
  };
}

module.exports = { check, tokens, nearest, SPACING, RADIUS, BORDER, KEYWORD_EASE };
