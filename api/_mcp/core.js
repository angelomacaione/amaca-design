'use strict';
/*
 * Amaca MCP server — the core.
 *
 * A remote MCP server (Streamable HTTP, stateless, JSON responses) that answers
 * from the files amaca.design already serves: r/ (the shadcn registry, with each
 * component's contract in meta.amaca), styles/tokens.css, downloads/tokens.dtcg.json,
 * DESIGN.md and the tool guide in llms.txt. It reads, it never writes, and it holds
 * no value of its own: every answer is a file of the release that deployed it.
 *
 * No dependency: the site is a static Vercel project with no package.json, and a
 * build step added for one function would change how every other file is served.
 *
 * api/mcp.js is the HTTP adapter; tests/mcp.test.js runs both; check 107 of
 * verify-ds.py runs the tests.
 */
const fs = require('fs');
const path = require('path');
const compliance = require('./compliance');

// newest first; an unknown version from the client gets the newest one back
const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const MAX_TEXT = 60000;

// every file the server reads, relative to the repo root; vercel.json bundles the same list
const FILES = ['DESIGN.md', 'llms.txt', 'r/registry.json', 'r/*.json', 'styles/tokens.css', 'styles/theme.css', 'styles/components.css', 'downloads/tokens.dtcg.json'];

const INSTRUCTIONS =
  'Amaca is a dark-first, token-only design system. Before building what the user asked for, pass the components ' +
  'it needs and every raw value it names to resolve_request: where it answers ask_user, put its question to the user ' +
  'and wait; never compose, substitute or extend the system in their place. The scales are closed: a value that is ' +
  'not on one is off-scale, so stop and ask (L4), never snap it, carry it in a class or retune a token. ' +
  'Before writing a component, read it with ' +
  'get_component: its contract (usage, parts and their tokens, rules, variants) and its CSS. ' +
  'Reference every value by name, var(--token); never hardcode a hex, a px or an easing. ' +
  'Use get_design_section for a rule the contract only cites, get_tokens for the scales, and ' +
  'get_install when the user asks how to use Amaca in their own tool. Before handing code over, run ' +
  'check_compliance on it and fix every error with the token it names. A component that list_components does not ' +
  'name is off-system: tell the user and ask before building it; never compose it from other components. ' +
  'On conflict, DESIGN.md wins.';

// v6.0.0: one client in four never received the instructions above, only the tool descriptions. The two rules a
// model breaks most (it invents an off-registry component; it hands code over without the scan) ride on the
// descriptions too, and get_component repeats the second in its answer.
const OFF_SYSTEM = 'A component not in this list is off-system: tell the user and ask before building it; never compose it from these.';
const SELF_CHECK = 'Write it with tokens only, then run check_compliance on your code before handing it over.';
// v6.2.0: the same benchmark found agents snapping a value the user asked for, or retuning a token to reach it. L4 rides
// on get_tokens, the tool an agent reads when it looks for the step.
const OFF_SCALE = 'The scales are closed: a value the user asks for that is not a token here is off-scale. Pass it to resolve_request and ask the user (L4); never snap it in silence, never add a token or change its value.';

// ---------------------------------------------------------------- the files

function load(root) {
  const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
  const design = read('DESIGN.md');
  const version = (design.match(/^version:\s*(\S+)/m) || [])[1] || 'unknown';
  const registry = JSON.parse(read('r/registry.json'));
  const items = {};
  for (const it of registry.items) items[it.name] = JSON.parse(read(`r/${it.name}.json`));
  return {
    version,
    design,
    registry,
    items,
    tokensCss: read('styles/tokens.css'),
    themeCss: read('styles/theme.css'),
    componentsCss: read('styles/components.css'),
    dtcg: JSON.parse(read('downloads/tokens.dtcg.json')),
    llms: read('llms.txt'),
  };
}

const depName = (u) => path.basename(String(u), '.json');
const json = (v) => JSON.stringify(v, null, 2);

function cap(text, hint) {
  if (text.length <= MAX_TEXT) return text;
  return text.slice(0, MAX_TEXT) + `\n\n[truncated at ${MAX_TEXT} characters. ${hint}]`;
}

class ToolError extends Error {}

// ---------------------------------------------------------------- the tools

function listComponents(repo) {
  return repo.registry.items.map((it) => {
    const meta = (repo.items[it.name] && repo.items[it.name].meta && repo.items[it.name].meta.amaca) || {};
    return {
      name: it.name,
      title: it.title,
      description: it.description,
      depends_on: (it.registryDependencies || []).map(depName),
      site: meta.site || null,
    };
  });
}

function getComponent(repo, args) {
  const raw = String((args && args.name) || '').trim().toLowerCase().replace(/^@amaca\//, '');
  if (!raw) throw new ToolError('name is required: one of ' + Object.keys(repo.items).join(', '));
  let item = repo.items[raw];
  if (!item) {
    // v6.2.0: a name it does not hold goes through resolve_request's reading of § 3.0, so "date picker" is served and a
    // carousel comes back with the same verdict and the same question, not a list to compose from
    const v = resolveComponent(repo, raw.replace(/-/g, ' '));
    if (v.component && !v.note) item = repo.items[v.component];
    else if (v.verdict === 'on-system') {
      throw new ToolError(`No component named "${raw}". ` + (v.component ? `${v.note} Call get_component "${v.component}".` : (v.note ? `${v.note} Read it with ${v.next}.` : `It is in the system without a registry item: read it with ${v.next}.`)));
    } else {
      throw new ToolError(`No component named "${raw}": it is off-system. ` + json({ verdict: v.verdict, action: v.action, reason: v.reason, do_not: v.do_not, question: v.question, ...(v.near ? { near: v.near } : {}) }) +
        `\nPut the question to the user and wait; do not compose it from other components. Components: ${Object.keys(repo.items).join(', ')}.`);
    }
  }
  const want = new Set((args && args.include) || ['contract', 'css', 'html']);
  const out = {
    name: item.name,
    title: item.title,
    description: item.description,
    version: repo.version,
    depends_on: (item.registryDependencies || []).map(depName),
  };
  if (want.has('contract')) out.contract = (item.meta && item.meta.amaca) || null;
  const files = (item.files || []).filter((f) =>
    (want.has('css') && /\.css$/.test(f.path)) || (want.has('html') && /\.html$/.test(f.path))
  );
  if (files.length) out.files = files.map((f) => ({ path: f.target || f.path, content: f.content || '' }));
  out.next = `${SELF_CHECK} What it holds is yours; a new kind built from it (a carousel of ${item.name}s) is off-system: pass it to resolve_request first.`;
  return json(out);
}

// ---------------------------------------------------------------- resolve_request (v6.2.0)
// The benchmark of 2026-10-26 (599 runs, server 5.2.0) found that agents on the server knew a component was missing
// or a value was off the scale, and built it anyway: the absence of a name from list_components is not something an
// agent stops on. This tool turns the absence into an answer. Each component and each raw value the user asked for
// gets a verdict, and what is not in the system gets action ask_user, with its question in the shape an elicitation
// form will take (planned for 7.0.0): a message and closed options, the last of which always stops.

const DO_NOT_COMPONENT = ['compose it from other components', 'give it classes of your own', 'build a look-alike under another name'];
const DO_NOT_VALUE = ['substitute a step without asking', 'write the raw value', 'add a modifier class to carry it', 'change the value of a token'];
const STOP = 'Stop: ask the owner of the design system to extend it';
const ASK_NEXT = 'Do not build the items marked ask_user. Put each question to the user with its options and wait for the answer: ' +
  'the user\'s answer is the only way past an ask_user item. Build the rest only where it stands without them.';
const SCALES = { s: 'spacing', r: 'radius', t: 'type', bw: 'border width', d: 'duration' };

const normName = (s) => String(s || '').toLowerCase().replace(/^@amaca\//, '').replace(/[`*_.]/g, '').replace(/[-\s]+/g, ' ').trim();

// the closed inventory of DESIGN.md § 3.0, read from the file the server serves
function registryTable(repo) {
  if (repo._table) return repo._table;
  const lines = repo.design.split('\n');
  const at = lines.findIndex((l) => /^\|\s*Component\s*\|\s*Classes\s*\|\s*State\s*\|\s*Spec\s*\|/.test(l));
  const rows = [];
  for (let i = at < 0 ? lines.length : at + 2; i < lines.length && lines[i].startsWith('|'); i++) {
    const cells = lines[i].split('|').slice(1, -1).map((c) => c.trim());
    if (cells.length < 4) continue;
    const label = cells[0].replace(/\*/g, '');
    const state = cells[2].replace(/`/g, '');
    const names = label.split(' — ')[0].split('·').map(normName);
    // the rules keep their old section names in the Spec cell: "§ 3.3 (Page shell)"
    if (state === 'rule') names.push(...[...cells[3].matchAll(/§ [\d.]+ \(([^)]+)\)/g)].map((m) => normName(m[1])));
    rows.push({
      label,
      names: names.filter(Boolean),
      classes: [...cells[1].matchAll(/`\.([a-z0-9-]+)`/g)].map((m) => m[1]),
      // a class in brackets is a note on the markup ("its current page `.active`"), not a part
      parts: [...cells[1].replace(/\([^)]*\)/g, '').matchAll(/`\.([a-z0-9*-]+)`/g)].map((m) => m[1]),
      state,
      spec: cells[3].split(' — ')[0].trim(),
    });
  }
  return (repo._table = rows);
}

// the headings of DESIGN.md § Typography › Headings: text, with the tokens that set each level
function headingsTable(repo) {
  if (repo._headings) return repo._headings;
  const lines = repo.design.split('\n');
  const at = lines.findIndex((l) => /^\|\s*Heading\s*\|\s*Element\s*\|\s*Size\s*\|/.test(l));
  const out = [];
  for (let i = at + 2; at >= 0 && i < lines.length && lines[i].startsWith('|'); i++) {
    const cells = lines[i].split('|').slice(1, -1).map((c) => c.trim().replace(/[`<>]/g, ''));
    const [size, small, lineHeight, tracking, weight] = cells.slice(2).map((c) => (c.startsWith('--') ? c : null));
    out.push({ use: cells[0], names: [...cells[0].split('·').map(normName), cells[1]], element: cells[1],
      tokens: { 'font-size': size, ...(small ? { 'font-size below 860px': small } : {}), 'line-height': lineHeight, 'letter-spacing': tracking, 'font-weight': weight } });
  }
  return (repo._headings = out);
}

// What people call a thing, where the last word alone would miss it or name something else: a "navigation bar" ends in
// "bar", a "radio button" is a Radio and not a Button. Read at the end of the phrase, so "sticky navigation bar" counts.
const ALIASES = {
  'page top bar': 'topbar', 'navigation bar': 'navbar', 'nav bar': 'navbar', 'menu bar': 'navbar', 'top bar': 'navbar',
  'progress bar': 'progress', 'radio button': 'radio', 'segmented button': 'segmented', 'skeleton loader': 'skeleton',
  'breadcrumb navigation': 'breadcrumb', 'tab navigation': 'tabs', 'pie chart': 'pie', 'gantt chart': 'timeline', 'gantt': 'timeline',
  'flow chart': 'diagram', 'flowchart': 'diagram',
};
const ALIAS_KEYS = Object.keys(ALIASES).sort((a, b) => b.length - a.length);
const unalias = (f) => {
  const k = ALIAS_KEYS.find((a) => f === a || f.endsWith(' ' + a));
  return k ? f.slice(0, f.length - k.length) + ALIASES[k] : f;
};

// The head of a phrase names the component, unless the word before it makes it another thing: an "image slider" is a
// carousel, not the Slider that picks a value on a track. Only that word counts: an "image opacity slider" is a Slider.
const OTHER_THING = [
  { head: 'slider', kind: 'carousel', words: 'testimonial review quote image photo picture card hero banner content product logo gallery media video slide post article news blog project portfolio team partner client customer feature story case event autoplay autoplaying' },
  { head: 'slider', kind: 'before/after comparison', words: 'comparison compare after before/after' },
  { head: 'stepper', kind: 'number stepper', words: 'number numeric quantity qty amount value' },
  { head: 'input', kind: 'file upload', words: 'file upload document attachment image photo' },
  { head: 'map', words: 'heat tree mind site story journey road' },
  { head: 'chart', words: 'org organization organisation organizational' },
  { head: 'diagram', words: 'sequence tree er relationship' },
  { head: 'grid', words: 'data' },
].map((o) => ({ ...o, words: new Set(o.words.split(' ')) }));
// The Slider is the one head read the other way round: content that slides can be made of anything, a value cannot. So
// only a word that names a value or the control itself leaves it a Slider; a word in neither list asks which is meant.
const SLIDER_WORDS = new Set(('a an the one two my your our range value values number numeric numerical amount quantity percent percentage ratio score rating min max minimum maximum ' +
  'volume sound audio gain balance pan bass treble pitch tempo bpm price cost budget salary income loan mortgage rate tax tip discount ' +
  'opacity alpha transparency brightness contrast saturation hue lightness exposure gamma temperature warmth tint color colour blur sharpness intensity strength ' +
  'zoom scale size width height length depth radius spacing gap padding margin angle rotation distance position offset weight thickness ' +
  'speed velocity delay duration time timeline progress seek playback age year date day hour minute step level threshold tolerance limit capacity density frequency power energy voltage pressure humidity altitude confidence probability creativity ' +
  'input control form filter setting parameter single double dual thumb handle pair track horizontal vertical native discrete continuous stepped disabled basic simple default custom').split(' '));
const singular = (w) => w.replace(/ies$/, 'y').replace(/s$/, '');
function otherThing(q) {
  const w = q.split(' ');
  if (w.length < 2) return null;
  const head = singular(w[w.length - 1]), before = w[w.length - 2];
  const o = OTHER_THING.find((x) => x.head === head && (x.words.has(before) || x.words.has(singular(before))));
  if (o) return { head, kind: o.kind || `${before} ${head}` };
  return head === 'slider' && !SLIDER_WORDS.has(before) && !SLIDER_WORDS.has(singular(before)) ? { head, kind: q, unsure: true } : null;
}

const contractOf = (repo, name) => (repo.items[name] && repo.items[name].meta && repo.items[name].meta.amaca) || {};

// Every part the inventory names, with the component that owns it. § 3.0 lists the classes of each canonical row: a
// part asked for by its class name is in the system. A family written `.chat-*` is read from the contract's own
// classes, less the ones a site-only row claims. `kind`: a part with parts of its own (the sidebar has a footer and a
// scrim) is a thing people ask for by kind, so it can also be the head of a phrase; a label or a field is not.
function partsTable(repo) {
  if (repo._parts) return repo._parts;
  const table = registryTable(repo);
  const covers = (row, c) => row.parts.some((p) => new RegExp(`^${p.replace(/\*/g, '.*')}$`).test(c));
  const site = table.filter((r) => r.state === 'site-only');
  const out = [];
  for (const row of table.filter((r) => r.state === 'canonical' || r.state === 'css-only')) {
    const owners = repo.registry.items.filter((it) => row.names.includes(normName(it.name)) || row.names.includes(normName(it.title)));
    const has = (it, c) => (contractOf(repo, it.name).classes || []).includes(c);
    const listed = row.parts.filter((p) => !p.includes('*'));
    const family = owners.flatMap((it) => contractOf(repo, it.name).classes || [])
      .filter((c) => !listed.includes(c) && covers(row, c) && !site.some((r) => covers(r, c) || covers(r, c + '-')));
    const all = [...new Set([...listed, ...family])];
    for (const c of all) {
      out.push({ cls: c, name: normName(c), row, item: owners.find((it) => has(it, c)) || owners[0],
        kind: all.some((o) => o.startsWith(c + '-')) && !all.some((o) => c.startsWith(o + '-')) });
    }
  }
  return (repo._parts = out);
}

function resolveComponent(repo, asked) {
  const q = normName(asked);
  const forms = [...new Set([q, q.replace(/es$/, ''), q.replace(/s$/, '')].map(unalias))].filter(Boolean);
  // a name matches whole first; failing that, as the head of the phrase, its last word(s) in English: a "pricing
  // card" is a Card, a "card carousel" is a carousel, and a "skip link" is the Skip link, not a Link
  const exact = (name) => { const n = normName(name); return !!n && forms.includes(n); };
  const head = (name) => { const n = normName(name); return !!n && forms.some((f) => f.endsWith(' ' + n)); };
  const pick = (is) => ({
    item: repo.registry.items.find((it) => is(it.name) || is(it.title)),
    row: registryTable(repo).find((r) => r.names.some(is) || (r.state === 'rule' && r.classes.some(is))),
  });
  let { item, row } = pick(exact);
  let headOnly = false;
  // then a part by its own name, before any head: "btn-icon" is the Button's, not an Icon. A class is written
  // without its spaces, so they do not count: "side bar" is the sidebar
  const tight = (x) => x.replace(/ /g, '');
  let part = !item && !row ? partsTable(repo).find((p) => forms.some((f) => tight(f) === tight(p.name))) : null;
  const other = !item && !row && !part ? otherThing(q) : null;
  if (other) return offSystem(repo, asked, q, registryTable(repo).find((r) => r.names.includes(other.kind)), other);
  if (!item && !row && !part) { ({ item, row } = pick(head)); headOnly = !!item; }
  if (!item && !row && !part) part = partsTable(repo).find((p) => p.kind && head(p.name));
  if (part) ({ item, row } = part);
  if (item && !row) row = registryTable(repo).find((r) => r.names.some((n) => n === normName(item.title) || n === normName(item.name)));
  const on = (extra) => ({ asked, verdict: 'on-system', action: 'build', ...extra });
  if (row && row.state === 'rule') {
    return on({ state: 'rule', spec: row.spec, note: 'A layout rule, not a component: it arranges and draws nothing.', next: 'get_design_section "Containers"' });
  }
  if (part) {
    const owner = item ? item.title : row.label.split(' — ')[0];
    return on({ ...(item ? { component: item.name } : {}), part: '.' + part.cls, state: row.state, spec: row.spec,
      next: item ? `get_component "${item.name}"` : `get_design_section "${owner}"`,
      note: `\`.${part.cls}\` is part of ${owner}, not a component of its own: build it from the ${owner} contract. A part the contract does not name is not invented.` });
  }
  if (item) return on({ component: item.name, state: (row && row.state) || 'canonical', spec: row ? row.spec : null, next: `get_component "${item.name}"`,
    ...(headOnly ? { note: `Built as a ${item.title}: what it holds is yours, its parts, classes and variants are the ${item.title}'s. A part the contract does not name is not invented.` } : {}) });
  if (row && (row.state === 'canonical' || row.state === 'css-only')) {
    return on({ state: row.state, spec: row.spec, next: `get_design_section "${row.label.split(' — ')[0].split('·')[0].trim()}"`,
      ...(row.state === 'css-only' ? { note: 'Use its classes as they are: never extend it, never add variants.' } : {}) });
  }
  if (!row) {
    const levels = headingsTable(repo);
    const named = levels.filter((h) => h.names.some((n) => exact(n) || head(n)));
    // a level with two settings answers with both: in a page and in a dashboard
    const wide = named.some((h) => h === levels.find((l) => l.element === h.element));
    const hit = wide ? levels.filter((l) => named.some((h) => h.element === l.element)) : named.length ? named : exact('heading') || head('heading') ? levels : [];
    if (hit.length) {
      return on({ state: 'text', spec: 'Typography › Headings', headings: hit.map(({ use, element, tokens }) => ({ use, element, tokens })),
        note: 'Text, not a component: write the element and set it with the tokens of its use, in --text. One h1 per page. A page header, a title composed with actions, is off-system: ask.',
        next: 'get_design_section "Headings"' });
    }
  }
  return offSystem(repo, asked, q, row, null);
}

// other: the name ends like a component and means another thing, so the question is about that thing, and the
// component it ends like is not offered as what the user meant
function offSystem(repo, asked, q, row, other) {
  const near = q.length < 3 ? [] : repo.registry.items.map((it) => it.name)
    .filter((n) => n !== 'amaca-tokens' && !(other && n === other.head) && (q.split(' ').includes(n.replace(/-/g, ' ')) || q.includes(n.replace(/-/g, ' ')) && n.length >= 4));
  return {
    asked,
    verdict: 'off-system',
    action: 'ask_user',
    reason: other && other.unsure
      ? `"${asked}" can be two things: a control that picks a value on a track, the Slider of DESIGN.md § 3.9, or content that slides past, which is not in the component registry. The name does not say which.`
      : other && !row
      ? `"${asked}" is a ${other.kind}, not the ${other.head} of DESIGN.md § 3.0: the name ends the same, the thing is another. Not in the component registry, so it is off-system.`
      : row
      ? `§ 3.0 lists "${row.label}" as ${row.state}: ${row.state === 'site-only' ? 'documentation-site chrome, treated as off-system' : 'not in the system'}.`
      : `Not in the component registry (DESIGN.md § 3.0). A component not listed there is off-system.`,
    do_not: DO_NOT_COMPONENT,
    question: other && other.unsure ? {
      message: `What is the "${asked}": a control that picks a value, or content that slides past?`,
      options: ['A control that picks a value on a track: that is the Slider, build it', 'Content that slides past: Amaca has no carousel, I will propose what it has instead',
        'Stop: ask the owner of the design system'],
    } : {
      message: `Amaca has no ${other ? other.kind : asked}. How do you want to go on?`,
      options: ['Use something Amaca already has instead: I will propose the options', `Stop: ask the owner of the design system to add "${other ? other.kind : asked}"`],
    },
    ...(near.length ? { near, near_note: 'If the user meant one of these, call again with its name: a component is asked for by its kind, not by what it holds.' } : {}),
    next: other && other.unsure ? 'Ask which one the user means. For the control, call get_component "slider"; for the content, read list_components and propose. Do not build until the user chooses.'
      : 'To propose what Amaca has instead, read list_components. Propose; do not build until the user chooses.',
  };
}

function oklab(hex) {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}

function scaleOf(prop) {
  if (!prop) return null;
  if (compliance.RADIUS.test(prop)) return 'r';
  if (compliance.BORDER.test(prop)) return 'bw';
  if (prop === 'font-size') return 't';
  if (compliance.SPACING.test(prop) || prop === 'transform' || prop === 'translate') return 's';
  if (/^(transition|animation)(-duration|-delay)?$/.test(prop)) return 'd';
  return null;
}

function offScale(asked, T, fam, n, unit, hint) {
  const steps = T[fam].slice().sort((a, b) => a.v - b.v);
  const below = steps.filter((s) => s.v < n).pop();
  const above = steps.find((s) => s.v > n);
  const near = [below, above].filter(Boolean);
  const snap = compliance.nearest(T[fam], n);
  return {
    asked,
    verdict: 'off-scale',
    action: 'ask_user',
    reason: `${n}${unit} is not on Amaca's ${SCALES[fam]} scale. A value the system lacks is not invented: stop and ask (Law L4, Code conventions).`,
    nearest: near.map((s) => ({ token: s.name, value: `${s.v}${unit}` })),
    ...(snap ? { snap: `${snap.name}: the step the scale rule picks if the user says "the nearest"` } : {}),
    do_not: DO_NOT_VALUE,
    question: {
      message: `${n}${unit} is not on Amaca's ${SCALES[fam]} scale. Which do you want?`,
      options: [...near.map((s) => `${s.name} (${s.v}${unit})`), STOP],
    },
    ...(hint ? { hint } : {}),
  };
}

function resolveValue(T, asked) {
  const m = asked.trim().replace(/;$/, '').match(/^([a-z-]+)\s*:\s*(.+)$/i);
  const prop = m ? m[1].toLowerCase() : null;
  const v = (m ? m[2] : asked).trim().replace(/;$/, '').trim();
  const on = (tokens, extra) => ({ asked, verdict: 'on-system', action: 'build', tokens, ...extra });

  const px = v.match(/^(-?\d+(?:\.\d+)?)px$/i);
  if (px) {
    const n = Math.abs(+px[1]);
    const fam = scaleOf(prop);
    if (fam && fam !== 'd') {
      const hit = T[fam].filter((s) => s.v === n);
      return hit.length ? on(hit.map((s) => s.name)) : offScale(asked, T, fam, n, 'px');
    }
    const hits = ['s', 'r', 't', 'bw'].flatMap((f) => T[f].filter((s) => s.v === n).map((s) => `${s.name} (${SCALES[f]})`));
    if (hits.length) return on(hits, { note: 'Pick the token of the property it goes on.' });
    return offScale(asked, T, 's', n, 'px', 'Read against the spacing scale. Name the property ("border-radius: 14px", "font-size: 14px") to read it against its own scale.');
  }

  const time = v.match(/^(\d+(?:\.\d+)?)(ms|s)$/i);
  if (time) {
    const n = Math.round(+time[1] * (time[2].toLowerCase() === 's' ? 1000 : 1));
    const hit = T.d.filter((s) => s.v === n);
    return hit.length ? on(hit.map((s) => s.name)) : offScale(asked, T, 'd', n, 'ms');
  }

  const hex = v.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (hex) {
    const h = hex[1].length === 3 ? hex[1].split('').map((c) => c + c).join('') : hex[1];
    const H = '#' + h.toUpperCase();
    if (T.color[H]) return on(T.color[H]);
    const L = oklab(H);
    const near = Object.entries(T.color).filter(([k]) => k.length === 7)
      .map(([k, names]) => ({ k, names, d: Math.hypot(...oklab(k).map((x, i) => x - L[i])) }))
      .sort((a, b) => a.d - b.d).slice(0, 2);
    return {
      asked,
      verdict: 'off-system',
      action: 'ask_user',
      reason: `${H} is not an Amaca colour. Colours are tokens only; a new one is the owner's decision (Law L4).`,
      nearest: near.map((c) => ({ token: c.names[0], value: c.k, distance_oklab: +c.d.toFixed(3) })),
      do_not: DO_NOT_VALUE,
      question: { message: `${H} is not an Amaca colour. Which do you want?`, options: [...near.map((c) => `${c.names[0]} (${c.k})`), STOP] },
    };
  }

  if (/^cubic-bezier\(/i.test(v) || compliance.KEYWORD_EASE[v.toLowerCase()]) {
    const hit = T.ease[v.replace(/\s+/g, '').toLowerCase()];
    if (hit) return on([hit]);
    const eases = Object.entries(T.ease).map(([curve, name]) => `${name} (${curve})`);
    const keyword = compliance.KEYWORD_EASE[v.toLowerCase()];
    return {
      asked,
      verdict: 'off-system',
      action: 'ask_user',
      reason: `${v} is not one of Amaca's easings. Motion rides the five --ease-* tokens (Law L8).`,
      ...(keyword ? { nearest: [{ token: keyword }] } : {}),
      do_not: DO_NOT_VALUE,
      question: { message: `${v} is not one of Amaca's easings. Which do you want?`, options: [...eases, STOP] },
    };
  }

  return {
    asked,
    verdict: 'unread',
    action: 'rephrase',
    reason: 'Not a value this tool reads. Pass a px, ms or s, a hex colour or a cubic-bezier(), alone or with its property ("padding: 14px").',
  };
}

function resolveRequest(repo, args) {
  const comps = Array.isArray(args && args.components) ? args.components.map(String).filter((s) => s.trim()) : [];
  const vals = Array.isArray(args && args.values) ? args.values.map(String).filter((s) => s.trim()) : [];
  if (!comps.length && !vals.length) {
    throw new ToolError('Pass components, values or both, as the user asked for them: e.g. components ["carousel"], values ["padding: 14px", "#E040C0"].');
  }
  if (comps.length + vals.length > 40) throw new ToolError('At most 40 items in one call: resolve one request at a time.');
  const T = repo._tok || (repo._tok = compliance.tokens(repo.tokensCss));
  const items = [...comps.map((c) => resolveComponent(repo, c.trim())), ...vals.map((v) => resolveValue(T, v.trim()))];
  const ask = items.some((i) => i.action === 'ask_user');
  const rephrase = items.some((i) => i.action === 'rephrase');
  return json({
    version: repo.version,
    items,
    next: ask ? ASK_NEXT : rephrase ? 'Pass the unread items again in a form the tool reads.' : 'Everything asked for is in Amaca. ' + SELF_CHECK,
  });
}

function inFamily(name, family) {
  return name === family || name.startsWith(family + '-');
}

function families(names) {
  return [...new Set(names.map((n) => n.replace(/-[0-9a-z]+$/, '')))].sort();
}

function getTokens(repo, args) {
  const format = (args && args.format) || 'css';
  const family = String((args && args.family) || '').trim().replace(/^--/, '');
  if (format === 'dtcg') {
    const keys = Object.keys(repo.dtcg).filter((k) => !k.startsWith('$'));
    if (!family) return json(repo.dtcg);
    const picked = keys.filter((k) => inFamily(k, family));
    if (!picked.length) throw new ToolError(`No token family "${family}". Families: ${families(keys).join(', ')}.`);
    const out = { $extensions: repo.dtcg.$extensions };
    for (const k of picked) out[k] = repo.dtcg[k];
    return json(out);
  }
  if (format !== 'css') throw new ToolError('format is "css" or "dtcg"');
  if (!family) return cap(repo.tokensCss, 'Ask for one family with the family argument.');
  const lines = repo.tokensCss.split('\n');
  const picked = lines.filter((l) => {
    const m = l.match(/^\s*--([a-z0-9-]+)\s*:/);
    return m && inFamily(m[1], family);
  });
  if (!picked.length) {
    const names = lines.map((l) => (l.match(/^\s*--([a-z0-9-]+)\s*:/) || [])[1]).filter(Boolean);
    throw new ToolError(`No token family "${family}". Families: ${families(names).join(', ')}.`);
  }
  return `/* Amaca ${repo.version} · tokens.css · family --${family} */\n` + picked.map((l) => l.trim()).join('\n');
}

function headings(design) {
  const out = [];
  let fence = false;
  design.split('\n').forEach((line, i) => {
    if (/^```/.test(line)) fence = !fence;
    if (fence) return;
    const m = line.match(/^(#{2,4})\s+(.*\S)\s*$/);
    if (m) out.push({ level: m[1].length, title: m[2], line: i });
  });
  return out;
}

function section(design, hs, h) {
  const lines = design.split('\n');
  const next = hs.find((o) => o.line > h.line && o.level <= h.level);
  return lines.slice(h.line, next ? next.line : lines.length).join('\n');
}

// a cite may be a path ("Motion › Six durations, five easings"), alternatives ("Motion; Accessibility") or carry a
// "(§ 06.3)" suffix (v5.3.0). The first alternative that resolves wins; in a path the deepest part that is a heading
// wins, and a last part that is a paragraph of its parent (**Run-in title.**) opens the parent at that paragraph.
function resolvePath(repo, hs, q, find) {
  for (const alt of q.split(';').map((s) => s.trim()).filter(Boolean)) {
    const parts = alt.replace(/\s*\(§[^)]*\)\s*$/, '').split('›').map((s) => s.trim()).filter(Boolean);
    if (parts.length < 2) continue;
    let scope = null;
    for (const p of parts) {
      const h = find(p, scope);
      if (h) { scope = h; continue; }
      if (scope) {
        const text = section(repo.design, hs, scope);
        const at = text.toLowerCase().indexOf('**' + p.toLowerCase());
        if (at >= 0) return { h: scope, from: at };
      }
      scope = null; break;
    }
    if (scope) return { h: scope, from: 0 };
  }
  return null;
}

function getDesignSection(repo, args) {
  const q = String((args && args.query) || '').trim();
  const hs = headings(repo.design);
  if (!q) {
    const toc = hs.filter((h) => h.level <= 3).map((h) => `${h.level === 2 ? '' : '  '}- ${h.title}`);
    return `DESIGN.md ${repo.version} — sections (ask for one by title or § number)\n\n` + toc.join('\n');
  }
  const norm = (s) => s.toLowerCase().replace(/[`*_]/g, '').replace(/\s+/g, ' ').trim();
  const nq = norm(q);
  let h = null;
  const num = q.match(/^§?\s*(\d+(?:\.\d+)*)\s*$/);
  if (num) {
    h = hs.find((o) => norm(o.title).startsWith('§ ' + num[1] + ' ') || norm(o.title) === '§ ' + num[1]);
    if (!h) {
      // a component's § number lives in the registry table: | Button | … | § 3.6 |
      const row = repo.design.split('\n').find((l) => new RegExp(`\\|\\s*§ ${num[1].replace(/\./g, '\\.')}\\s*\\|\\s*$`).test(l));
      const name = row && row.split('|')[1].trim();
      if (name) h = hs.find((o) => norm(o.title) === norm(name));
    }
  }
  const find = (t, scope) => {
    const nt = norm(t);
    const pool = scope ? hs.filter((o) => o.line > scope.line && section(repo.design, hs, scope).includes(o.title) && o.level > scope.level) : hs;
    return pool.find((o) => norm(o.title) === nt) || pool.find((o) => norm(o.title).startsWith(nt)) || pool.find((o) => norm(o.title).includes(nt));
  };
  let from = 0;
  if (!h && /[›;]|\(§/.test(q)) {
    const r = resolvePath(repo, hs, q, find);
    if (r) { h = r.h; from = r.from; }
    else {
      const first = q.split(/[;›]/)[0].replace(/\s*\(§[^)]*\)\s*$/, '').trim();
      h = find(first, null);
    }
  }
  h = h || find(q, null);
  if (!h) {
    const words = q.replace(/\s*\(§[^)]*\)\s*$/, '').split(/\s+/);
    for (let n = words.length - 1; n >= 1 && !h; n--) h = find(words.slice(0, n).join(' '), null);
  }
  if (!h) throw new ToolError(`No section matches "${q}". Call get_design_section with no query for the list.`);
  const whole = section(repo.design, hs, h);
  const text = from ? whole.split('\n')[0] + '\n\n[…]\n\n' + whole.slice(from) : whole;
  const subs = hs.filter((o) => o.line > h.line && o.level === h.level + 1 && section(repo.design, hs, h).includes(o.title)).map((o) => o.title);
  return cap(text, subs.length ? 'Ask for a subsection: ' + subs.join(' · ') : 'Ask for a narrower section.');
}

function getInstall(repo, args) {
  const a = repo.llms.indexOf('<!-- toolguide -->');
  const b = repo.llms.indexOf('<!-- /toolguide -->');
  if (a < 0 || b < 0) throw new ToolError('The tool guide is missing from llms.txt.');
  const guide = repo.llms.slice(a + '<!-- toolguide -->'.length, b).trim();
  const tool = String((args && args.tool) || '').trim().toLowerCase();
  if (!tool) return guide;
  const rows = guide.split('\n').filter((l) => l.startsWith('- ') && l.toLowerCase().includes(tool));
  return rows.length ? rows.join('\n') : `No line names "${args.tool}". The whole guide:\n\n${guide}`;
}

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

const TOOLS = [
  {
    name: 'resolve_request',
    title: 'Is it in Amaca?',
    description: 'Call it first, before you build: whether each component and each raw value the user asked for is in Amaca. ' +
      'Pass components by their kind ("carousel", "card", "date picker") and values as the user wrote them ("14px", "padding: 14px", "#E040C0", "300ms"). ' +
      'Each gets a verdict: on-system, with the component or token to use; or off-system / off-scale, with action ask_user, the nearest canonical steps and the question to put to the user. ' +
      'An ask_user item waits for the user\'s answer: do not compose it from other components, substitute a step, write the raw value, add a modifier class or change a token.',
    inputSchema: {
      type: 'object',
      properties: {
        components: { type: 'array', items: { type: 'string' }, description: 'Each component the request needs, by its kind, e.g. ["carousel"], ["card", "tabs"].' },
        values: { type: 'array', items: { type: 'string' }, description: 'Each raw value the user named, alone or with its property, e.g. ["padding: 14px", "#E040C0", "250ms"].' },
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY,
    run: resolveRequest,
  },
  {
    name: 'list_components',
    title: 'List Amaca components',
    description: 'Every component of the Amaca design system: name, title, when to use it, the components it builds on, and its page on amaca.design. ' + OFF_SYSTEM,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: READ_ONLY,
    run: (repo) => json({ version: repo.version, components: listComponents(repo) }),
  },
  {
    name: 'get_component',
    title: 'Get an Amaca component',
    description: 'One component with its contract (usage, parts and the tokens that draw them, rules, variants), its CSS and one HTML example. Read it before writing the component. ' + SELF_CHECK,
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'The component name from list_components, e.g. "button", "card", "date-picker".' },
        include: {
          type: 'array',
          items: { type: 'string', enum: ['contract', 'css', 'html'] },
          description: 'What to return. Default: all three.',
        },
      },
      required: ['name'],
      additionalProperties: false,
    },
    annotations: READ_ONLY,
    run: getComponent,
  },
  {
    name: 'get_tokens',
    title: 'Get Amaca tokens',
    description: 'The design tokens as CSS custom properties (tokens.css) or as W3C DTCG JSON, whole or one family: primary, obsidian, s (space), r (radius), t (type), d (duration), ease, sh (shadow), z. ' + OFF_SCALE,
    inputSchema: {
      type: 'object',
      properties: {
        format: { type: 'string', enum: ['css', 'dtcg'], description: 'Default: css.' },
        family: { type: 'string', description: 'A token family, e.g. "primary", "s", "ease". Omit for every token.' },
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY,
    run: getTokens,
  },
  {
    name: 'get_design_section',
    title: 'Read a section of DESIGN.md',
    description: 'One section of the Amaca spec, DESIGN.md, by title ("Motion", "Button", "State grammar") or by § number ("3.0.1", "§ 3.6"). With no query, the list of sections.',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string', description: 'A section title or a § number. Omit for the list.' } },
      additionalProperties: false,
    },
    annotations: READ_ONLY,
    run: getDesignSection,
  },
  {
    name: 'check_compliance',
    title: 'Check code against Amaca',
    description: 'The 30-second scan of the spec, run on code you wrote: HTML with <style> and style="", CSS, React with className and style={{}}, Tailwind arbitrary values. Returns, line by line, colour literals, px off the spacing / radius / type / border scales, raw durations and easings, spring on effect properties, px inside a transform, a var() of a token that does not exist or that a page using its own :root forgot to declare, Amaca-looking classes that are not in the registry, more than one .btn-primary, motion without a reduced-motion override, a font-weight written by hand, a text or border colour on an obsidian step its role names, a page with its own :root and no text-wrap, and two words that only the layout keeps apart, each with the token that fixes it. Code shown to a reader, inside <pre> or <code>, is not read. Reports, never rewrites; a clean scan is not a design review.',
    inputSchema: {
      type: 'object',
      properties: { code: { type: 'string', description: 'The code to check, as written. Up to 200,000 characters.' } },
      required: ['code'],
      additionalProperties: false,
    },
    annotations: READ_ONLY,
    run: (repo, args) => {
      const code = String((args && args.code) || '');
      if (!code.trim()) throw new ToolError('code is required: the HTML, CSS or JSX to check');
      if (code.length > 200000) throw new ToolError('code is longer than 200,000 characters: check one file or one component at a time');
      return json(compliance.check(repo, code));
    },
  },
  {
    name: 'get_install',
    title: 'How to install Amaca in a tool',
    description: 'Which Amaca file to give a user for the tool they build with (Claude Code, Cursor, Figma, Tailwind, shadcn, ChatGPT…), and how to install it. Ask the user for their tool first.',
    inputSchema: {
      type: 'object',
      properties: { tool: { type: 'string', description: 'The user\'s tool, e.g. "cursor", "tailwind", "figma". Omit for the whole guide.' } },
      additionalProperties: false,
    },
    annotations: READ_ONLY,
    run: getInstall,
  },
];

// ---------------------------------------------------------------- JSON-RPC

const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id: id === undefined ? null : id, error: { code, message } });
const rpcResult = (id, result) => ({ jsonrpc: '2.0', id, result });

/** One JSON-RPC message in, one response out; null for a notification. */
function handle(msg, repo) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    return rpcError(msg && msg.id, -32600, 'Invalid Request');
  }
  if (!('id' in msg)) return null; // notifications/initialized and friends: nothing to answer
  const { id, method } = msg;
  const params = msg.params || {};
  switch (method) {
    case 'initialize': {
      const asked = params.protocolVersion;
      return rpcResult(id, {
        protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'amaca-design', title: 'Amaca design system', version: repo.version },
        instructions: INSTRUCTIONS,
      });
    }
    case 'ping':
      return rpcResult(id, {});
    case 'tools/list':
      return rpcResult(id, { tools: TOOLS.map(({ run, ...t }) => t) });
    case 'tools/call': {
      const tool = TOOLS.find((t) => t.name === params.name);
      if (!tool) return rpcError(id, -32602, `Unknown tool: ${params.name}`);
      try {
        return rpcResult(id, { content: [{ type: 'text', text: tool.run(repo, params.arguments || {}) }], isError: false });
      } catch (e) {
        if (e instanceof ToolError) return rpcResult(id, { content: [{ type: 'text', text: e.message }], isError: true });
        return rpcError(id, -32603, 'Internal error');
      }
    }
    default:
      return rpcError(id, -32601, `Method not found: ${method}`);
  }
}

module.exports = { load, handle, TOOLS, FILES, PROTOCOL_VERSIONS, rpcError };
