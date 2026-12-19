'use strict';
// The Amaca MCP server, tested against the repo it ships with: node --test tests/
// Check 107 of verify-ds.py runs this file. Behaviour, not implementation:
// every assertion is something a client would see.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');

const ROOT = path.resolve(__dirname, '..');
const core = require('../api/_mcp/core');
const compliance = require('../api/_mcp/compliance');
const handler = require('../api/mcp');
const repo = core.load(ROOT);

const DESIGN = fs.readFileSync(path.join(ROOT, 'DESIGN.md'), 'utf8');
const VERSION = DESIGN.match(/^version:\s*(\S+)/m)[1];
const REGISTRY = JSON.parse(fs.readFileSync(path.join(ROOT, 'r/registry.json'), 'utf8'));

const rpc = (method, params, id = 1) => core.handle({ jsonrpc: '2.0', id, method, params }, repo);
const call = (name, args) => rpc('tools/call', { name, arguments: args }).result;
const text = (r) => r.content[0].text;

// ---------------------------------------------------------------- protocol

test('initialize names the server at the version DESIGN.md states', () => {
  const r = rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } }).result;
  assert.equal(r.serverInfo.name, 'amaca-design');
  assert.equal(r.serverInfo.version, VERSION);
  assert.equal(r.protocolVersion, '2025-06-18');
  assert.ok(r.capabilities.tools);
  assert.match(r.instructions, /DESIGN\.md wins/);
});

test('initialize answers an older protocol in kind and an unknown one with the newest', () => {
  assert.equal(rpc('initialize', { protocolVersion: '2025-03-26' }).result.protocolVersion, '2025-03-26');
  assert.equal(rpc('initialize', { protocolVersion: '1999-01-01' }).result.protocolVersion, core.PROTOCOL_VERSIONS[0]);
});

test('a notification gets no answer, ping gets an empty one', () => {
  assert.equal(core.handle({ jsonrpc: '2.0', method: 'notifications/initialized' }, repo), null);
  assert.deepEqual(rpc('ping').result, {});
});

test('a malformed message, an unknown method and an unknown tool are JSON-RPC errors', () => {
  assert.equal(core.handle({ id: 1, method: 'ping' }, repo).error.code, -32600);
  assert.equal(core.handle([], repo).error.code, -32600);
  assert.equal(rpc('resources/list').error.code, -32601);
  assert.equal(rpc('tools/call', { name: 'delete_everything' }).error.code, -32602);
});

test('tools/list offers the seven tools, all read-only, each with an input schema', () => {
  const tools = rpc('tools/list').result.tools;
  assert.deepEqual(tools.map((t) => t.name).sort(),
    ['check_compliance', 'get_component', 'get_design_section', 'get_install', 'get_tokens', 'list_components', 'resolve_request']);
  for (const t of tools) {
    assert.equal(t.inputSchema.type, 'object');
    assert.equal(t.annotations.readOnlyHint, true);
    assert.equal(t.run, undefined);
  }
});

// ---------------------------------------------------------------- the tools

test('list_components is the shadcn registry, item for item', () => {
  const r = JSON.parse(text(call('list_components', {})));
  assert.equal(r.version, VERSION);
  assert.deepEqual(r.components.map((c) => c.name), REGISTRY.items.map((i) => i.name));
});

test('get_component returns the contract, the CSS and the example of every registry item', () => {
  for (const it of REGISTRY.items) {
    const res = call('get_component', { name: it.name });
    assert.equal(res.isError, false, it.name);
    const c = JSON.parse(text(res));
    const item = JSON.parse(fs.readFileSync(path.join(ROOT, 'r', `${it.name}.json`), 'utf8'));
    assert.deepEqual(c.contract, (item.meta && item.meta.amaca) || null, it.name);
    assert.deepEqual(c.files.map((f) => f.content), item.files.map((f) => f.content), it.name);
  }
});

test('get_component takes the @amaca/ namespace and any case, and can return the contract alone', () => {
  const c = JSON.parse(text(call('get_component', { name: '@amaca/Button', include: ['contract'] })));
  assert.equal(c.name, 'button');
  assert.ok(c.contract.rules.length > 0);
  assert.equal(c.files, undefined);
  assert.deepEqual(c.depends_on, ['amaca-tokens']);
});

test('get_component names the components when the name is wrong, and suggests a near one', () => {
  const miss = call('get_component', { name: 'datepicker' });
  assert.equal(miss.isError, true);
  assert.match(text(miss), /date-picker/);
  assert.equal(call('get_component', {}).isError, true);
});

test('get_tokens returns one family and nothing else', () => {
  const t = text(call('get_tokens', { family: 'primary' }));
  assert.match(t, /--primary-500:\s*#F051D5/);
  assert.doesNotMatch(t, /--obsidian-/);
  const s = text(call('get_tokens', { family: '--s' }));
  assert.match(s, /--s-4:/);
  assert.doesNotMatch(s, /--sh-/);
});

test('get_tokens returns the whole tokens.css, and the DTCG file whole or by family', () => {
  assert.equal(text(call('get_tokens', {})), repo.tokensCss);
  const d = JSON.parse(text(call('get_tokens', { format: 'dtcg', family: 'ease' })));
  assert.ok(d['ease-decel'] && d['ease-spring']);
  assert.equal(d['d-base'], undefined);
  assert.equal(call('get_tokens', { family: 'magenta' }).isError, true);
  assert.equal(call('get_tokens', { format: 'scss' }).isError, true);
});

test('get_design_section finds a section by title, by its § number and by a component § number', () => {
  assert.match(text(call('get_design_section', { query: 'Motion' })), /^## Motion/);
  assert.match(text(call('get_design_section', { query: '3.0.1' })), /^### § 3\.0\.1 State grammar/);
  assert.match(text(call('get_design_section', { query: '§ 3.6' })), /^### Button/);
  const toc = text(call('get_design_section', {}));
  assert.match(toc, /- Colors/);
  assert.equal(call('get_design_section', { query: 'zzz-not-a-section' }).isError, true);
});

test('get_design_section opens a path, alternatives, a § suffix and the cites of earlier releases', () => {
  assert.match(text(call('get_design_section', { query: 'Motion › Six durations, five easings' })), /\*\*Six durations, five easings/);
  assert.match(text(call('get_design_section', { query: 'Shapes › Radius' })), /^### Radius/);
  assert.match(text(call('get_design_section', { query: 'Motion › Spatial vs Effects; Accessibility' })), /^## Motion[\s\S]*Spatial vs Effects/);
  // the cites of 5.2.0, opened without rewriting them: the deepest part that exists wins
  for (const q of ['Motion › Easing tokens', 'Motion › Duration tokens', 'Motion › Spatial vs effects (§ 06.3)',
    'Color › Tints · alpha (§ 01.6)', 'Motion › CSS kill-switch; Accessibility floor', 'Button rules', 'Color; Code conventions']) {
    assert.equal(call('get_design_section', { query: q }).isError, false, q);
  }
});

test('get_install is the tool guide of llms.txt, whole or for one tool', () => {
  const all = text(call('get_install', {}));
  assert.match(all, /Which file for which tool/);
  const cursor = text(call('get_install', { tool: 'Cursor' }));
  assert.match(cursor, /amaca-plugin\.zip/);
  assert.doesNotMatch(cursor, /Google Stitch/);
  assert.match(all, /https:\/\/www\.amaca\.design\/mcp\b/, 'the guide names this server');
});

// ---------------------------------------------------------------- check_compliance

const scan = (code) => JSON.parse(text(call('check_compliance', { code })));
const find = (r, rule, found) => r.findings.find((f) => f.rule === rule && (found === undefined || f.found.includes(found)));

const BAD = `<style>
.hero{padding:13px 24px;color:#F051D5;background:rgba(0,0,0,.5);border-radius:10px;font-size:14px;
transition: background 300ms var(--ease-spring), transform 600ms cubic-bezier(0.16, 1, 0.3, 1);}
</style>
<a href="#add">x</a>
<button class="btn btn-primary btn-big">A</button><button class="btn btn-primary">B</button>
<div className="p-[13px] bg-[#07090B] rounded-[8px] duration-[250ms]"></div>
<div style={{ paddingTop: 10, marginLeft: '6px' }}></div>`;

test('check_compliance names the token that fixes each value', () => {
  const r = scan(BAD);
  assert.equal(r.version, VERSION);
  assert.equal(find(r, 'colour-literal', '#F051D5').fix, 'var(--primary-500)');
  assert.ok(find(r, 'colour-literal', 'rgba'));
  assert.equal(find(r, 'raw-px', 'padding: 24px').fix, 'var(--s-6)');
  assert.match(find(r, 'raw-px', 'padding: 13px').fix, /^var\(--s-3\) \(12px; it snaps/);
  assert.match(find(r, 'raw-px', 'border-radius: 10px').fix, /^var\(--r-md\)/);
  assert.match(find(r, 'raw-px', 'font-size: 14px').fix, /^var\(--t-small\)/);
  assert.match(find(r, 'raw-duration', '300ms').fix, /^var\(--d-base\)/, 'nearest step: 350 is closer than 200');
  assert.equal(find(r, 'raw-easing', 'cubic-bezier').fix, 'var(--ease-decel)');
  assert.ok(find(r, 'spring-on-effect', 'background'));
  assert.ok(find(r, 'reduced-motion'));
});

test('check_compliance reads Tailwind arbitrary values and React style objects', () => {
  const r = scan(BAD);
  assert.equal(find(r, 'colour-literal', 'bg-[#07090B]').fix, 'bg-obsidian-950');
  assert.equal(find(r, 'raw-px', 'rounded-[8px]').fix, 'rounded-md');
  assert.match(find(r, 'raw-px', 'p-[13px]').fix, /^p-3 /);
  assert.match(find(r, 'raw-duration', 'duration-[250ms]').fix, /^duration-\(--d-quick\)/);
  assert.match(find(r, 'raw-px', 'padding-top: 10px').fix, /^var\(--s-2\)/);
  assert.match(find(r, 'raw-px', 'margin-left: 6px').fix, /^var\(--s-1\)/, 'at equal distance, the smaller step');
  assert.equal(r.findings.filter((f) => f.found === '#07090B').length, 0, 'a Tailwind hex is reported once, as its class');
});

test('check_compliance warns on classes off the registry and on a second primary', () => {
  const r = scan(BAD);
  const w = find(r, 'class-off-registry', 'btn-big');
  assert.equal(w.severity, 'warning');
  assert.equal(find(r, 'one-primary').severity, 'warning');
  assert.equal(r.findings.filter((f) => f.found.includes('#add')).length, 0, 'an href is not a colour');
});

test('check_compliance leaves alone what is not a value: comments, percentages, token definitions, project classes', () => {
  const r = scan(`/* #FFF is banned */
.x{top:50%;left:50%}
:root{--brand: #F051D5;}
<div class="list-reset nav-main is-open"></div>`);
  assert.deepEqual(r.findings, []);
  assert.match(r.note, /not a review/);
});

test('check_compliance finds no error in the registry\'s own code (the calibration)', () => {
  for (const it of REGISTRY.items) {
    const item = JSON.parse(fs.readFileSync(path.join(ROOT, 'r', `${it.name}.json`), 'utf8'));
    for (const f of item.files) {
      const errors = scan(f.content).findings.filter((x) => x.severity === 'error');
      assert.deepEqual(errors, [], `${it.name} ${f.path}`);
    }
  }
});

test('check_compliance accepts what the system prescribes: the reduced-motion kill-switch and the parked skip link', () => {
  const r = scan(`.skip-link{position:absolute;left:var(--s-3);top:-100px}
.skip-link:focus{top:var(--s-3)}
.x{transition:opacity var(--d-quick) var(--ease-decel)}
@media (prefers-reduced-motion: reduce){
  *,*::before{animation-duration:0.01ms !important;transition-duration:0.01ms !important}
  .x{transition:none}
}`);
  assert.deepEqual(r.findings, []);
  const off = scan(`.hero{top:-100px}
.x{transition-duration:0.01ms}
@media (prefers-reduced-motion: reduce){.x{transition-duration:150ms}}`);
  assert.ok(find(off, 'raw-px', 'top: 100px'), '-100px off the skip link is still off the scale');
  assert.ok(find(off, 'raw-duration', '0.01ms'), '0.01ms outside the reduced-motion block is still a raw duration');
  assert.ok(find(off, 'raw-duration', '150ms'), 'a real duration inside the block is still a raw duration');
});

test('check_compliance treats loops and delays as warnings, and wants code', () => {
  const r = scan('.l{animation:spin 1400ms linear infinite}\n.a{transition:opacity var(--d-quick) var(--ease-decel) 80ms}\n@media (prefers-reduced-motion: reduce){.l{animation:none}}');
  assert.equal(r.summary.errors, 0);
  assert.ok(find(r, 'loop-clock'));
  assert.ok(find(r, 'raw-delay', '80ms'));
  assert.equal(call('check_compliance', { code: '  ' }).isError, true);
});

test('check_compliance names the role where a component writes its step: text and borders, an error (v6.2.0)', () => {
  const r = scan('.a{color:var(--obsidian-300);border:var(--bw-1) solid var(--obsidian-700)}\n.b{background:var(--obsidian-800);color:var(--obsidian-400)}\n.c{color:var(--text-muted)}');
  const w = r.findings.filter((f) => f.rule === 'raw-ramp-in-component');
  assert.equal(w.length, 2, 'a text and a border; a fill and a step with no role are left alone');
  assert.ok(w.every((f) => f.severity === 'error'), 'a warning for one release in v6.1.0, an error from v6.2.0');
  assert.ok(find(r, 'raw-ramp-in-component', 'color: var(--obsidian-300)').fix.startsWith('var(--text-muted)'));
  assert.ok(find(r, 'raw-ramp-in-component', 'border: var(--obsidian-700)').fix.startsWith('var(--border)'));
});

test('check_compliance reads the page, not the code it shows: <pre> and <code> are examples (v6.1.0)', () => {
  const css = '.btn { color: #F051D5; padding: 13px; }';
  const shown = scan('<pre><code>' + css + '</code></pre>\n<p>The brand is <code>#F051D5</code>.</p>');
  assert.equal(shown.findings.length, 0, 'an example and a mention are not the page\'s style');
  const real = scan('<style>' + css + '</style>');
  assert.ok(find(real, 'colour-literal') && find(real, 'raw-px'), 'the same code as the page\'s own style keeps its two errors');
  const attr = scan('<code style="color:#F051D5">brand</code>');
  assert.ok(find(attr, 'colour-literal'), 'a style on the <code> tag itself is still read');
  const lines = scan('<pre>\n.a{}\n</pre>\n<div style="padding:13px"></div>');
  assert.equal(find(lines, 'raw-px').line, 4, 'line numbers survive the blanking');
});

test('check_compliance holds every font-weight to the --fw-* scale, and leaves @font-face alone (v6.1.0)', () => {
  const r = scan('.a{font-weight:600}\n.b{font-weight:bold}\n.c{font-weight:var(--fw-bold)}\n@font-face{font-family:"X";font-weight:600}');
  const w = r.findings.filter((f) => f.rule === 'raw-weight');
  assert.equal(w.length, 2, 'two weights by hand, one token, one @font-face');
  assert.ok(find(r, 'raw-weight', 'font-weight: 600').fix.startsWith('var(--fw-bold)'));
  assert.ok(find(r, 'raw-weight', 'font-weight: bold').fix === 'var(--fw-bold)');
  const jsx = scan('<p style={{ fontWeight: 500 }}>x</p>');
  assert.ok(find(jsx, 'raw-weight', 'font-weight: 500'), 'a JSX number is a weight, not a px');
});

test('check_compliance flags every var() nobody declares, with the nearest tokens (v6.3.0)', () => {
  const unknown = (code) => scan(code).findings.filter((f) => f.rule === 'token-unknown');
  const r = unknown('.x{background:var(--bg);color:var(--fg-main)}');
  assert.deepEqual(r.map((f) => [f.found, f.severity]), [['--bg', 'error'], ['--fg-main', 'error']]);
  assert.match(r[0].fix, /nearest are --surface,/);
  assert.match(r[1].fix, /nearest are --text,/);
  for (const f of unknown('.x{gap:var(--space-4);margin:var(--zork);border-color:var(--line)}')) {
    for (const n of f.fix.match(/nearest are ([^.]*)\./)[1].split(', ')) assert.ok(repo.tokensCss.includes(n + ':'), `${f.found}: ${n} is a token`);
  }
  assert.equal(unknown('<div className="bg-[var(--bg)]"></div>').length, 1, 'a Tailwind arbitrary value');
  assert.equal(unknown('.x{color:var(--bg, red)}').length, 1, 'a fallback does not make a name exist');
  assert.equal(unknown('.x{top:var(--float-top)}').length, 1, 'a hook of a component is optional: read bare, it is not set');
  for (const ok of ['.a{--i:1;order:var(--i)}', '<i style="--stp-dot:8px"></i><style>.a{width:var(--stp-dot)}</style>', "<li style={{ '--i': 2 }} /><style>{`.a{order:var(--i)}`}</style>",
    "<li style={{ ['--i' as string]: 2 }} /><style>{`.a{order:var(--i)}`}</style>", "el.style.setProperty('--k', 1); css`.b{order:var(--k)}`", '@property --p{syntax:"*";inherits:false}.b{order:var(--p)}',
    '.a{color:var(--color-primary-500)}', '.a{top:var(--float-top, 0px)}', '/* var(--bg) */', '<p>Write it as var(--token).</p>', '<pre>.x{color:var(--bg)}</pre>']) {
    assert.deepEqual(unknown(ok).map((f) => f.found), [], ok);
  }
});

test('check_compliance finds no unknown token in the repo: its stylesheets, its page, its examples', () => {
  const files = ['styles/tokens.css', 'styles/theme.css', 'styles/components.css', 'index.html'].map((f) => [f, fs.readFileSync(path.join(ROOT, f), 'utf8')]);
  for (const it of REGISTRY.items) for (const f of JSON.parse(fs.readFileSync(path.join(ROOT, 'r', `${it.name}.json`), 'utf8')).files) files.push([f.path, f.content]);
  for (const f of ['DESIGN.md', 'README.md', 'downloads/amaca.md', 'downloads/AGENTS.md', 'downloads/AI-INSTRUCTIONS.md']) {
    const md = fs.readFileSync(path.join(ROOT, f), 'utf8');
    for (const m of md.matchAll(/```(?:html|css|jsx|tsx)\n([\s\S]*?)```/g)) files.push([f, m[1]]);
  }
  for (const [f, code] of files) {
    const r = compliance.check(repo, code); // the page is past the size the tool accepts, not past the rule
    assert.deepEqual((r.findings || r).filter((x) => x.rule === 'token-unknown').map((x) => `${x.line} ${x.found}`), [], f);
  }
});

test('raw-weight leaves @font-face alone wherever it stands, and nothing else', () => {
  const face = '@font-face{font-family:Satoshi;src:url(a.woff2);font-weight:400}';
  const weights = (code) => scan(code).findings.filter((f) => f.rule === 'raw-weight').length;
  for (const code of [face, `<style>${face}</style>`, `<!DOCTYPE html><html><head><style type="text/css">\n  ${face}\n${face}</style>`, `<style>{\`${face}\`}</style>`]) {
    assert.equal(weights(code), 0, code);
  }
  assert.equal(weights('<style>h1{font-weight:700}</style>'), 1, 'the first rule after <style> is still read');
  assert.equal(weights(`<style>${face}h1{font-weight:700}</style>`), 1, 'and so is the one after a @font-face');
});

// ---------------------------------------------------------------- the two rules a client without instructions needs (v6.0.0)

test('the tool descriptions carry the off-system rule and the self-check, for clients that never read the instructions', () => {
  const tools = Object.fromEntries(JSON.parse(JSON.stringify(rpc('tools/list').result.tools)).map((t) => [t.name, t]));
  assert.match(tools.list_components.description, /off-system/);
  assert.match(tools.get_component.description, /check_compliance/);
  const got = JSON.parse(text(call('get_component', { name: 'button' })));
  assert.match(got.next, /check_compliance/);
  const miss = call('get_component', { name: 'kanban-board' });
  assert.equal(miss.isError, true);
  assert.match(text(miss), /off-system/);
});

// ---------------------------------------------------------------- the server's own words follow L4 (v6.2.0)

test('instructions and get_tokens carry L4: an off-scale value stops and asks', () => {
  assert.match(rpc('initialize', {}).result.instructions, /off-scale[^.]*stop and ask \(L4\)/);
  const tools = Object.fromEntries(rpc('tools/list').result.tools.map((t) => [t.name, t]));
  assert.match(tools.get_tokens.description, /off-scale[^.]*\. Pass it to resolve_request and ask the user \(L4\)/);
});

test('check_compliance: a snap tells the agent to ask when the user asked for the value; an off-registry class is not composed around', () => {
  const r = JSON.parse(text(call('check_compliance', { code: '<style>.x{padding:14px;transition:opacity 300ms}</style><button class="btn btn-big">x</button>' })));
  const by = (rule) => r.findings.find((f) => f.rule === rule).fix;
  assert.match(by('raw-px'), /If the user asked for 14px, do not snap: ask them, L4/);
  assert.match(by('raw-duration'), /If the user asked for 300ms, do not snap/);
  assert.match(by('class-off-registry'), /remove it and ask the user \(resolve_request\)/);
  assert.doesNotMatch(by('class-off-registry'), /compose the canonical ones/);
});

test('get_component reads a name the way resolve_request does: served, pointed, or off-system with its question', () => {
  assert.equal(JSON.parse(text(call('get_component', { name: 'Date Picker' }))).name, 'date-picker');
  assert.equal(JSON.parse(text(call('get_component', { name: 'buttons' }))).name, 'button');
  const pricing = call('get_component', { name: 'pricing card' });
  assert.equal(pricing.isError, true);
  assert.match(text(pricing), /Built as a Card[\s\S]*get_component "card"/);
  assert.match(text(call('get_component', { name: 'grid' })), /Read it with get_design_section "Containers"/);
  const car = text(call('get_component', { name: 'carousel' }));
  assert.match(car, /"action": "ask_user"/);
  assert.match(car, /Stop: ask the owner/);
  assert.match(JSON.parse(text(call('get_component', { name: 'card' }))).next, /carousel of cards\) is off-system: pass it to resolve_request/);
});

// ---------------------------------------------------------------- resolve_request: the absence becomes an answer (v6.2.0)
// The benchmark of 2026-10-26: agents knew the carousel was missing and the 14px off the scale, and built them anyway.

const resolve = (args) => JSON.parse(text(call('resolve_request', args)));
const one = (args) => resolve(args).items[0];

test('resolve_request is the first tool, and the instructions send the agent to it before building', () => {
  assert.equal(rpc('tools/list').result.tools[0].name, 'resolve_request');
  assert.match(rpc('initialize', {}).result.instructions, /resolve_request[^.]*ask_user/);
});

test('resolve_request: a component the registry does not name is off-system, and waits for the user', () => {
  const r = resolve({ components: ['testimonial carousel'] });
  const it = r.items[0];
  assert.equal(it.verdict, 'off-system');
  assert.equal(it.action, 'ask_user');
  assert.ok(it.do_not.some((d) => /compose/.test(d)));
  assert.ok(it.question.message && it.question.options.length >= 2);
  assert.match(it.question.options[it.question.options.length - 1], /^Stop/);
  assert.match(r.next, /ask_user/);
});

test('resolve_request reads the closed inventory of § 3.0: its off-system rows, its site-only chrome, its rules', () => {
  assert.equal(one({ components: ['empty state'] }).verdict, 'off-system');
  assert.equal(one({ components: ['file upload'] }).verdict, 'off-system');
  const grid = one({ components: ['grid'] });
  assert.equal(grid.verdict, 'on-system');
  assert.equal(grid.state, 'rule');
});

test('resolve_request finds every registry item by name and by title, in any case and plural', () => {
  for (const it of REGISTRY.items) {
    for (const q of [it.name, it.title, it.title.toUpperCase(), it.name + 's']) {
      const r = one({ components: [q] });
      assert.equal(r.verdict, 'on-system', q);
      if (r.component) assert.equal(r.component, it.name, q);
    }
  }
  assert.equal(one({ components: ['@amaca/button'] }).component, 'button');
});

test('resolve_request names a component by its head: a pricing card is a Card, a card carousel is not', () => {
  const card = one({ components: ['pricing card'] });
  assert.equal(card.component, 'card');
  assert.match(card.note, /not invented/);
  const car = one({ components: ['card carousel'] });
  assert.equal(car.verdict, 'off-system');
  assert.deepEqual(car.near, ['card']);
  const skip = one({ components: ['skip link'] });
  assert.equal(skip.component, undefined, 'the Skip link of § 3.4, not a Link');
  assert.equal(skip.spec, '§ 3.4');
});

// The benchmark on 6.2.0: ten runs of twelve asked for "sidebar", were told it is off-system, and six left it out.
test('resolve_request finds a part by its own name: the sidebar is the Navigation', () => {
  for (const q of ['sidebar', 'Sidebar', 'side bar', 'sidebars', 'sidebar navigation', 'navigation', 'navbar', 'top bar', 'app sidebar', 'sidebar-footer']) {
    const r = one({ components: [q] });
    assert.equal(r.verdict, 'on-system', q);
    assert.equal(r.component, 'navigation', q);
    assert.equal(r.spec, '§ 3.26', q);
  }
  const bar = one({ components: ['sidebar'] });
  assert.equal(bar.part, '.sidebar');
  assert.equal(bar.action, 'build');
  assert.match(bar.note, /part of Navigation/);
  assert.equal(one({ components: ['btn-icon'] }).component, 'button', 'a part before the head of the phrase');
  assert.equal(one({ components: ['chat-attach'] }).component, 'chat', 'a family written .chat-*');
  assert.equal(one({ components: ['hexmap'] }).spec, '§ 3.43', 'a component with no registry item');
  assert.match(text(call('get_component', { name: 'sidebar' })), /Call get_component "navigation"/);
});

test('resolve_request: every class a canonical row of § 3.0 lists is on-system, at that row', () => {
  const rows = DESIGN.split('\n').filter((l) => /\| canonical \|/.test(l) && /`\./.test(l)).map((l) => l.split('|').map((c) => c.trim()));
  assert.ok(rows.length > 40);
  for (const [, label, classes, , spec] of rows) {
    for (const m of classes.replace(/\([^)]*\)/g, '').matchAll(/`\.([a-z0-9-]+)`/g)) {
      const r = one({ components: [m[1]] });
      assert.equal(r.verdict, 'on-system', `${label}: ${m[1]}`);
      assert.equal(r.spec, spec.split(' — ')[0], `${label}: ${m[1]}`);
    }
  }
});

test('resolve_request: a thing is found by what people call it, not by its last word (v6.3.0)', () => {
  const to = { navigation: ['navigation bar', 'Navigation Bar', 'nav bar', 'top bar', 'menu bar', 'sticky navigation bar'], progress: ['progress bar'], radio: ['radio button', 'radio buttons'],
    skeleton: ['skeleton loader'], breadcrumb: ['breadcrumb navigation'], tabs: ['tab navigation'], segmented: ['segmented button'], diagram: ['flow chart', 'flowchart'], chart: ['bar chart', 'line chart'], button: ['icon button'] };
  for (const [name, asks] of Object.entries(to)) for (const q of asks) assert.equal(one({ components: [q] }).component, name, q);
  assert.equal(one({ components: ['navigation bar'] }).part, '.navbar');
  assert.equal(one({ components: ['page top bar'] }).part, '.topbar');
  assert.equal(one({ components: ['pie chart'] }).spec, '§ 3.41');
  assert.equal(one({ components: ['gantt chart'] }).spec, '§ 3.42');
});

test('resolve_request: a name that ends like a component and means another thing is off-system (v6.3.0)', () => {
  for (const q of ['testimonial slider', 'testimonials slider', 'image slider', 'card slider', 'hero slider', 'Image Sliders', 'full width hero slider']) {
    const r = one({ components: [q] });
    assert.equal(r.verdict, 'off-system', q);
    assert.equal(r.action, 'ask_user', q);
    assert.match(r.question.message, /no carousel/, q);
    assert.ok(!(r.near || []).includes('slider'), `${q}: the Slider is not what the user meant`);
  }
  assert.match(text(call('get_component', { name: 'image-slider' })), /no carousel/);
  for (const q of ['slider', 'range slider', 'volume slider', 'price range slider', 'image opacity slider']) assert.equal(one({ components: [q] }).component, 'slider', q);
  for (const q of ['before after slider', 'quantity stepper', 'heat map', 'file input', 'org chart', 'sequence diagram', 'data grid']) assert.equal(one({ components: [q] }).verdict, 'off-system', q);
  assert.match(one({ components: ['file input'] }).reason, /File upload/);
  for (const q of ['form stepper', 'region map', 'search input', 'flowchart diagram', 'image grid']) assert.equal(one({ components: [q] }).verdict, 'on-system', q);
});

test('resolve_request: before "slider" only a value or a control word means the Slider; any other word asks which (v6.3.0)', () => {
  for (const q of ['slider', 'sliders', 'a slider', 'single slider', 'slider pair', 'range slider', 'dual range slider', 'volume slider', 'price slider', 'price range slider', 'opacity slider',
    'image opacity slider', 'brightness slider', 'zoom slider', 'speed slider', 'temperature slider', 'font size slider', 'min-max slider']) {
    const r = one({ components: [q] });
    assert.equal(r.verdict, 'on-system', q);
    assert.equal(r.component, 'slider', q);
  }
  for (const q of ['brand slider', 'avatar slider', 'Brand Sliders', 'book slider', 'homepage slider']) {
    const r = one({ components: [q] });
    assert.equal(r.verdict, 'off-system', q);
    assert.equal(r.action, 'ask_user', q);
    assert.equal(r.component, undefined, q);
    assert.match(r.question.message, /a control that picks a value, or content that slides past\?/, q);
    assert.doesNotMatch(r.question.message + r.reason, /carousel/, `${q}: the server does not know that it is one`);
    assert.match(r.question.options[r.question.options.length - 1], /^Stop/);
    assert.match(r.next, /get_component "slider"/);
  }
  assert.match(one({ components: ['logo slider'] }).question.message, /no carousel/, 'a known word keeps the carousel question');
  assert.equal(one({ components: ['onboarding stepper'] }).component, 'stepper', 'the other names still read their head');
  assert.match(text(call('get_component', { name: 'brand-slider' })), /ask_user/);
});

test('resolve_request: a rule answers to its section name too', () => {
  const shell = one({ components: ['page shell'] });
  assert.equal(shell.verdict, 'on-system');
  assert.equal(shell.state, 'rule');
});

test('resolve_request: a heading is text, on-system with the tokens of its level; a page header still asks', () => {
  for (const q of ['page title', 'h1', 'H1', 'heading 1']) {
    const r = one({ components: [q] });
    assert.equal(r.verdict, 'on-system', q);
    assert.equal(r.state, 'text', q);
    assert.deepEqual(r.headings.map((h) => h.element), ['h1', 'h1'], q);
    assert.deepEqual(r.headings.map((h) => h.tokens['font-size']), ['--t-h1', '--t-h3'], 'a page, then a dashboard');
    assert.match(r.headings[1].use, /dashboard/);
  }
  for (const q of ['dashboard title', 'page title in a dashboard']) {
    const r = one({ components: [q] });
    assert.deepEqual(r.headings.map((h) => [h.element, h.tokens['font-size'], h.tokens['font-size below 860px']]), [['h1', '--t-h3', '--t-h3-fluid']], q);
  }
  const px = (t) => Number(fs.readFileSync(path.join(ROOT, 'styles/tokens.css'), 'utf8').match(new RegExp(`${t}:\\s*(\\d+)px`))[1]);
  const dash = ['h1', 'h2', 'h3'].map((q) => one({ components: [q] }).headings.find((h) => /dashboard/.test(h.use)).tokens['font-size']);
  assert.deepEqual(dash, ['--t-h3', '--t-h5', '--t-h6']);
  assert.ok(px(dash[0]) > px(dash[1]) && px(dash[1]) > px(dash[2]), 'no heading of a dashboard is larger than the one above it');
  assert.equal(one({ components: ['h4'] }).headings.length, 1);
  for (const q of ['heading', 'headings']) {
    assert.deepEqual([...new Set(one({ components: [q] }).headings.map((h) => h.element))], ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'], q);
  }
  const css = fs.readFileSync(path.join(ROOT, 'styles/components.css'), 'utf8');
  const tokens = fs.readFileSync(path.join(ROOT, 'styles/tokens.css'), 'utf8');
  for (let n = 1; n <= 6; n++) {
    const { element, tokens: t } = one({ components: ['h' + n] }).headings[0];
    assert.equal(element, 'h' + n);
    for (const v of Object.values(t)) assert.ok(tokens.includes(v + ':'), v);
    const drawn = css.match(new RegExp(`\\n\\.ty-h${n}\\{([^}]*)\\}`))[1];
    for (const p of ['font-size', 'line-height', 'font-weight']) assert.ok(drawn.includes(`${p}:var(${t[p]})`), `h${n} ${p}: the site draws it the same`);
  }
  assert.match(text(call('get_design_section', { query: 'Headings' })), /^### Headings/);
  for (const q of ['page header', 'header', 'title bar', 'h7', 'hero']) assert.equal(one({ components: [q] }).action, 'ask_user', q);
});

test('the Navigation contract offers the sidebar to an app and a dashboard', () => {
  const c = JSON.parse(text(call('get_component', { name: 'navigation' })));
  assert.match(c.description, /sidebar for an app, a dashboard or documentation/);
  assert.doesNotMatch(JSON.stringify(c.contract.usage), /sidebar for documentation|nav\*\* for documentation/i);
});

test('resolve_request: the parts open no door to what is absent, nor to the site chrome', () => {
  for (const q of ['carousel', 'card carousel', 'sidebar carousel', 'hero', 'tree view', 'command palette', 'file upload', 'empty state', 'active', 'chat-demo', 'chat-anatomy', 'law-pct-num', 'ai-rules']) {
    const r = one({ components: [q] });
    assert.equal(r.verdict, 'off-system', q);
    assert.equal(r.action, 'ask_user', q);
  }
});

test('resolve_request: a value between two steps is off-scale, with both steps and a stop, read against its property', () => {
  const pad = one({ values: ['padding: 14px'] });
  assert.equal(pad.verdict, 'off-scale');
  assert.equal(pad.action, 'ask_user');
  assert.deepEqual(pad.nearest.map((n) => n.token), ['--s-3', '--s-4']);
  assert.match(pad.snap, /^--s-3/, 'at equal distance the scale rule picks the smaller');
  assert.ok(pad.do_not.some((d) => /substitute/.test(d)) && pad.do_not.some((d) => /modifier class/.test(d)));
  assert.deepEqual(one({ values: ['border-radius: 14px'] }).nearest.map((n) => n.token), ['--r-lg', '--r-xl']);
  assert.deepEqual(one({ values: ['font-size: 14px'] }).nearest.map((n) => n.token), ['--t-small', '--t-body']);
  assert.equal(one({ values: ['300ms'] }).verdict, 'off-scale');
});

test('resolve_request: a value on the scale names its token, in px, ms and s', () => {
  assert.deepEqual(one({ values: ['padding: 16px'] }).tokens, ['--s-4']);
  assert.deepEqual(one({ values: ['0.35s'] }).tokens, ['--d-base']);
  assert.deepEqual(one({ values: ['cubic-bezier(0.34, 1.56, 0.64, 1)'] }).tokens, ['--ease-spring']);
  assert.match(resolve({ values: ['padding: 16px'], components: ['button'] }).next, /check_compliance/);
});

test('resolve_request: a colour is a token or off-system, never snapped in silence', () => {
  assert.deepEqual(one({ values: ['#F051D5'] }).tokens, ['--primary-500']);
  const m = one({ values: ['#E040C0'] });
  assert.equal(m.verdict, 'off-system');
  assert.equal(m.action, 'ask_user');
  assert.ok(m.nearest.some((n) => n.token === '--primary-500'));
  assert.equal(one({ values: ['10vw'] }).action, 'rephrase');
  assert.equal(call('resolve_request', {}).isError, true);
});

// ---------------------------------------------------------------- the law behind every finding (v5.3.0)

const LAWS = (() => {
  const rows = {};
  for (const l of DESIGN.split('\n')) {
    const c = l.split('|').map((x) => x.trim());
    if (/^[LC]\d+$/.test(c[1] || '')) rows[c[1]] = l;
  }
  return rows;
})();

test('every finding cites a section that opens and a law whose Check column names it back', () => {
  const FX = path.join(ROOT, 'tests/fixtures/compliance/mutants');
  const all = [BAD, '.a{transition:opacity var(--d-quick) var(--ease-decel) 80ms}', '.w{font-weight:600}', '.r{color:var(--obsidian-300)}', ...fs.readdirSync(FX).map((f) => fs.readFileSync(path.join(FX, f), 'utf8'))];
  const seen = new Map();
  for (const src of all) for (const f of scan(src).findings) seen.set(`${f.rule}|${f.cite}|${f.law}`, f);
  const rules = new Set([...seen.values()].map((f) => f.rule));
  for (const r of ['colour-literal', 'raw-px', 'raw-duration', 'raw-easing', 'spring-on-effect', 'loop-clock', 'raw-delay', 'one-primary', 'reduced-motion', 'class-off-registry', 'raw-weight', 'raw-ramp-in-component', 'line-breaks', 'joined-words']) {
    assert.ok(rules.has(r), `no sample produces ${r}`);
  }
  for (const f of seen.values()) {
    assert.equal(call('get_design_section', { query: f.cite }).isError, false, `${f.rule}: the cite "${f.cite}" does not open`);
    assert.ok(LAWS[f.law], `${f.rule}: law ${f.law} is not in the Law or Conventions table`);
    assert.ok(LAWS[f.law].includes('`' + f.rule + '`'), `${f.rule}: the Check column of ${f.law} does not name it`);
  }
});

// ---------------------------------------------------------------- v6.3.0: line breaks, joined words, the text badge

test('check_compliance stops a page with its own :root and no text-wrap, and nothing else (v6.3.0)', () => {
  const page = (css, head = '') => `${head}<style>:root{--s-6:24px}${css}</style><main><h1>A title</h1> <p>Text.</p></main>`;
  const none = find(scan(page('')), 'line-breaks');
  assert.equal(none.severity, 'error');
  assert.equal(none.law, 'C12');
  assert.match(none.fix, /h1,h2,h3,h4,h5,h6\{text-wrap:balance\} p,li,dd,blockquote,figcaption,td\{text-wrap:pretty\}/);
  const half = find(scan(page('h1{text-wrap:balance}')), 'line-breaks');
  assert.ok(/pretty/.test(half.found) && !/balance/.test(half.found), 'it names only the one that is missing');
  for (const ok of [page('h1{text-wrap:balance}p{text-wrap:pretty}'), page('h1{text-wrap-style:balance}p{text-wrap-style:pretty}'),
    page('', '<link rel="stylesheet" href="styles/tokens.css">'), '<style>.a{color:var(--text)}</style><p>No :root.</p>',
    ':root{--s-6:24px}', '<style>:root{--s-6:24px}</style>']) assert.equal(find(scan(ok), 'line-breaks'), undefined, ok);
});

test('check_compliance warns where only the layout keeps two words apart, and leaves alone what is meant to touch (v6.3.0)', () => {
  const joined = (h) => scan(h).findings.filter((f) => f.rule === 'joined-words');
  const origin = joined('<div>\n<span>MCP di Amaca</span><b>42,3k</b></div>');
  assert.equal(origin.length, 1, 'the case it was written for');
  assert.deepEqual([origin[0].severity, origin[0].line, origin[0].found, origin[0].law], ['warning', 2, 'MCP di Amaca|42,3k', 'C13']);
  for (const bad of ['<p><b>a</b><!-- gap --><i>b</i></p>', '<p><span>Total:</span><b>12</b></p>', '<p><b>one<i>two</i></b><span>three</span></p>',
    '<div className="row"><span>{label}</span><b>{value}</b></div>', '<p><span title="a > b">one</span><b>two</b></p>', '<ul><li><b>a</b><i>b</i><li>c</ul>']) assert.equal(joined(bad).length, 1, bad);
  for (const ok of ['<p><b>a</b> <i>b</i></p>', '<p><b>a</b>\n<i>b</i></p>', '<p><b>a</b>&nbsp;<i>b</i></p>', '<p><b>a </b><i>b</i></p>', '<p><b>a</b><br><i>b</i></p>',
    '<p><b>42</b><span>%</span></p>', '<p><b>350</b><small>ms</small></p>', '<p><b>H</b><sub>2</sub></p>',
    '<p><span>(</span><b>a</b><span>)</span></p>', '<p><b>styles</b><span>/tokens</span></p>', '<p><b>a</b><span>&middot; b</span></p>',
    '<p><span aria-hidden="true">1</span><b>Cart</b></p>', '<div><button>Back</button><button>Next</button></div>',
    '<li class="stepper-step"><span class="stepper-label">Cart</span><span class="stepper-meta">Done</span></li>',
    '<pre><b>a</b><i>b</i></pre>', '<code><b>a</b><i>b</i></code>', '<script>const t = "<b>a</b><i>b</i>";</script>', '<p><b>a</b>{" "}<i>b</i></p>']) assert.equal(joined(ok).length, 0, ok);
});

// the shared cases: the skill's verify-output.py answers the same file, and check 142 of verify-ds.py compares the two
test('line-breaks looks at the elements the rule reaches, joined-words knows a unit from a word (v6.3.0)', () => {
  const cases = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/text-rules.json'), 'utf8'));
  assert.ok(cases.length >= 80);
  for (const c of cases) {
    const f = scan(c.source).findings;
    assert.deepEqual(f.filter((x) => x.rule === 'line-breaks').flatMap((x) => ['balance', 'pretty'].filter((v) => x.found.includes(v))), c['line-breaks'], c.name);
    assert.deepEqual(f.filter((x) => x.rule === 'joined-words').map((x) => [x.line, x.found]), c['joined-words'], c.name);
  }
});

test('the registry and every example of DESIGN.md carry neither finding', () => {
  const files = REGISTRY.items.flatMap((it) => JSON.parse(fs.readFileSync(path.join(ROOT, 'r', `${it.name}.json`), 'utf8')).files.map((f) => [it.name + ' ' + f.path, f.content]));
  const examples = [...DESIGN.matchAll(/```html\n([\s\S]*?)```/g)].map((m) => ['DESIGN.md:' + DESIGN.slice(0, m.index).split('\n').length, m[1]]);
  for (const [name, src] of [...files, ...examples]) {
    assert.deepEqual(scan(src).findings.filter((f) => /line-breaks|joined-words/.test(f.rule)).map((f) => f.found), [], name);
  }
});

test('the text badge is a variant of the Badge, found by its class and by what people call it (v6.3.0)', () => {
  const r = one({ components: ['badge-text'] });
  assert.equal(r.verdict, 'on-system');
  assert.equal(r.component, 'badge');
  assert.equal(one({ components: ['text badge'] }).component, 'badge');
  const got = JSON.parse(text(call('get_component', { name: 'badge' })));
  assert.ok(got.contract.classes.includes('badge-text'));
  assert.match(JSON.stringify(got.contract.variants), /badge-text/);
  assert.match(JSON.stringify(got), /\.badge-text\s*\{/);
  assert.deepEqual(scan('<td><span class="badge badge-text badge-success">Shipped</span></td>').findings, []);
});

// ---------------------------------------------------------------- Part D: real agent outputs (v5.3.0)
// The clean fixtures are outputs of the 2026-10 benchmark that the system holds correct; a mutant carries one known
// deviation and names it in its first line. The guards on the exemptions (skip link, kill-switch) are the
// 'accepts what the system prescribes' test above. A fixture that starts failing means the rule is wrong or the
// fixture is updated with a line in the changelog: never in silence.

test('Part D: the clean outputs of the benchmark get no finding at all', () => {
  const dir = path.join(ROOT, 'tests/fixtures/compliance/clean');
  const files = fs.readdirSync(dir);
  assert.ok(files.length >= 5);
  for (const f of files) {
    const r = scan(fs.readFileSync(path.join(dir, f), 'utf8'));
    assert.deepEqual(r.findings.map((x) => `${x.line} ${x.severity} ${x.rule} ${x.found}`), [], f);
  }
});

test('Part D: every mutant gets exactly the rule it expects, and no other error', () => {
  const dir = path.join(ROOT, 'tests/fixtures/compliance/mutants');
  const files = fs.readdirSync(dir);
  assert.ok(files.length >= 10);
  for (const f of files) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    const m = src.match(/^\/\*\s*expect:\s*(error|warning)\s+([a-z-]+)\s*\*\//);
    assert.ok(m, `${f}: no expect line`);
    const [, severity, rule] = m;
    const r = scan(src);
    assert.ok(r.findings.some((x) => x.rule === rule && x.severity === severity), `${f}: no ${severity} ${rule}`);
    const other = r.findings.filter((x) => x.rule !== rule && (x.severity === 'error' || x.rule === 'class-off-registry'));
    assert.deepEqual(other.map((x) => `${x.line} ${x.rule} ${x.found}`), [], f);
  }
});

// ---------------------------------------------------------------- HTTP

function req(method, body, asStream) {
  const r = asStream ? Readable.from([Buffer.from(body)]) : {};
  r.method = method;
  r.headers = { 'content-type': 'application/json' };
  if (!asStream && body !== undefined) r.body = body;
  return r;
}

function res() {
  const r = { headers: {}, statusCode: 0, body: '' };
  r.setHeader = (k, v) => { r.headers[k.toLowerCase()] = v; };
  r.end = (b) => { r.body = b || ''; r.done = true; };
  return r;
}

test('HTTP: a POSTed request is answered in JSON, open to any origin', async () => {
  const out = res();
  await handler(req('POST', { jsonrpc: '2.0', id: 7, method: 'tools/list' }), out);
  assert.equal(out.statusCode, 200);
  assert.match(out.headers['content-type'], /application\/json/);
  assert.equal(out.headers['access-control-allow-origin'], '*');
  assert.equal(JSON.parse(out.body).id, 7);
});

test('HTTP: a raw body stream is read too, and bad JSON is a parse error', async () => {
  const ok = res();
  await handler(req('POST', JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }), true), ok);
  assert.equal(ok.statusCode, 200);
  const bad = res();
  await handler(req('POST', '{not json', true), bad);
  assert.equal(bad.statusCode, 400);
  assert.equal(JSON.parse(bad.body).error.code, -32700);
});

test('HTTP: a notification is accepted with 202 and no body', async () => {
  const out = res();
  await handler(req('POST', { jsonrpc: '2.0', method: 'notifications/initialized' }), out);
  assert.equal(out.statusCode, 202);
  assert.equal(out.body, '');
});

test('HTTP: a batch gets one answer per request', async () => {
  const out = res();
  await handler(req('POST', [
    { jsonrpc: '2.0', id: 1, method: 'ping' },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
  ]), out);
  assert.deepEqual(JSON.parse(out.body).map((m) => m.id), [1, 2]);
});

test('HTTP: GET and DELETE are 405, OPTIONS is a CORS preflight', async () => {
  for (const m of ['GET', 'DELETE']) {
    const out = res();
    await handler(req(m), out);
    assert.equal(out.statusCode, 405, m);
    assert.equal(out.headers.allow, 'POST, OPTIONS');
  }
  const pre = res();
  await handler(req('OPTIONS'), pre);
  assert.equal(pre.statusCode, 204);
  assert.match(pre.headers['access-control-allow-headers'], /MCP-Protocol-Version/);
});

// ---------------------------------------------------------------- deploy

test('vercel.json serves the published URL /mcp from the function', () => {
  const v = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
  assert.ok(v.rewrites.some((r) => r.source === '/mcp' && r.destination === '/api/mcp'));
});

test('vercel.json bundles every file the server reads', () => {
  const v = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
  const inc = v.functions['api/mcp.js'].includeFiles;
  const src = fs.readFileSync(path.join(ROOT, 'api/_mcp/core.js'), 'utf8');
  for (const m of src.matchAll(/\bread\('([^']+)'\)/g)) assert.ok(core.FILES.includes(m[1]), `${m[1]} is read and not in FILES`);
  for (const f of core.FILES) {
    const covered = inc.includes(f) || (f.startsWith('r/') && inc.includes('r/*.json'));
    assert.ok(covered, `vercel.json does not bundle ${f}`);
  }
});
