import { fileURLToPath } from 'node:url';
// Böngészős végigpróba az oktatófelülethez (Oktató nézet, léptető, ütemezés témakör).
// Használat: node tests/e2e/oktato-test.mjs <docs> <shots>
// A docs/ mappát /oprezh/ alatt szolgálja ki ugyanebben a folyamatban. Az elvárt értékeket a
// worktree motorjából és magyarázó moduljából importálja, így a UI és a motor eltérése is kiderül.
// Hibás állítás, konzolhiba vagy pageerror esetén 1-es kilépési kóddal ér véget.
//
// Bővítés (FEAT-002/003): a SUBTOPICS tábla új témakör-blokkal (lapcsere, holtpont) bővíthető;
// a `checkSubtopic` a témakörtől független (a léptető és a szövegek összevetése közös).
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { chromium } from 'playwright';

const WORKTREE = fileURLToPath(new URL('../../src', import.meta.url)).replace(/\/$/, '');
const { runScheduler } = await import(`file://${WORKTREE}/engine/scheduling.js`);
const { explainScheduling } = await import(`file://${WORKTREE}/engine/explain/scheduling.js`);
const { formatValue } = await import(`file://${WORKTREE}/engine/answers.js`);
const { PAGERS, fifo } = await import(`file://${WORKTREE}/engine/paging.js`);
const { explainPaging } = await import(`file://${WORKTREE}/engine/explain/paging.js`);
const { simulateDeadlock, parseTaskLine } = await import(`file://${WORKTREE}/engine/deadlock.js`);
const { explainDeadlock } = await import(`file://${WORKTREE}/engine/explain/deadlock.js`);
const { toTaskLine } = await import(`file://${WORKTREE}/engine/answers.js`);
const samples = JSON.parse(await readFile(`${WORKTREE}/data/samples.json`, 'utf8'));

const root = process.argv[2];
const shots = process.argv[3];
if (!root || !shots) {
  console.error('Használat: node oktato-test.mjs <docs mappa> <képernyőkép-mappa>');
  process.exit(2);
}
await mkdir(shots, { recursive: true });
const PORT = Number(process.env.E2E_PORT || 4178);
const BASE = `http://localhost:${PORT}/oprezh/`;
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.pdf': 'application/pdf', '.wasm': 'application/wasm', '.svg': 'image/svg+xml' };
const server = createServer(async (req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (!p.startsWith('/oprezh/')) { res.writeHead(404).end(); return; }
  p = p.slice('/oprezh'.length);
  if (p.endsWith('/')) p += 'index.html';
  try {
    const data = await readFile(normalize(join(root, p)));
    res.writeHead(200, { 'content-type': mime[extname(p)] || 'application/octet-stream' });
    res.end(data);
  } catch { res.writeHead(404).end('nf'); }
}).listen(PORT);

const browser = await chromium.launch();
const errors = [];
let passed = 0;
let failed = 0;
const assert = (cond, msg) => {
  console.log(`${cond ? 'OK  ' : 'HIBA'} ${msg}`);
  if (cond) passed++; else failed++;
};
const noOverflow = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

// --- Az oktató ütemezési altémái: a chip felirata, az algoritmus és a futtatás beállítása ---
const sampleOf = (id) => samples.scheduling.find((s) => s.id === id);
const SUBTOPICS = [
  { chip: 'FCFS', algorithm: 'fcfs', config: () => ({}), priority: false },
  { chip: 'SJF', algorithm: 'sjf', sampleId: '2020-zh-5', config: () => ({}), priority: false },
  { chip: 'SRTF', algorithm: 'srtf', config: () => ({ cpus: 1 }), priority: false },
  { chip: 'Round Robin', algorithm: 'rr', config: (p) => ({ quantum: p[0] }), priority: false, params: 1 },
  { chip: 'Prioritásos', algorithm: 'priority', config: () => ({}), priority: true },
  {
    chip: 'Többszintű (statikus/dinamikus)',
    algorithm: 'multilevel',
    sampleId: '2025-zh-1',
    config: () => sampleOf('2025-zh-1').config,
    priority: true,
  },
  { chip: 'MFQ (visszacsatolt sorok)', algorithm: 'mfq', sampleId: '2025-pzh-8', config: (p) => ({ quantums: [p[0], p[1]] }), priority: false, params: 2 },
  { chip: 'Két CPU (SRTF, globális sor)', algorithm: 'srtf', sampleId: '2024-zh-13', config: () => ({ cpus: 2 }), priority: false },
];

// Az adatmező ZH-jelölése: `T1 [érkezés,löket]`, prioritással `T1 [prioritás,érkezés,löket]`
// (a sima `T1 0 3` alak is elfogadott, ugyanebben a sorrendben).
function parseTasks(text, withPriority) {
  return text.split('\n').map((l) => l.trim()).filter(Boolean).map((line) => {
    const [id, ...n] = line.split(/[\s,;[\]]+/).filter(Boolean).map((x, i) => (i ? Number(x) : x));
    if (withPriority) return { id, priority: n[0], arrival: n[1], burst: n[2] };
    return { id, arrival: n[0], burst: n[1] };
  });
}

// A motor szerinti elvárt magyarázat. `fromSample`: a ZH-minta címkéit használja a felület.
function expectedExplain(sub, tasks, paramValues, fromSample) {
  const cfg = sub.config(paramValues);
  const result = runScheduler(sub.algorithm, tasks, {
    quantum: cfg.quantum,
    cpus: cfg.cpus,
    config: cfg,
    trace: true,
  });
  let labels = {};
  // A PR óta a lépésszöveg és a futási sorrend a taszkazonosítót írja ki, a mintánál is.
  const explained = explainScheduling(tasks, result, { labels });
  const timelines = result.timelines || [result.timeline];
  const resultLines = explained.final.sequence.map(
    (s, c) => `Futási sorrend${timelines.length > 1 ? ` (${c + 1}. CPU)` : ''}: ${s.join(' ')}`.trim(), // a UI textContent-je trimmelt (üres CPU-sorrendnél nincs záró szóköz)
  );
  resultLines.push(`Átlagos várakozási idő: ${formatValue(explained.final.averages.waiting)}`);
  return { explained, resultLines };
}

const stepCount = async (page) => {
  const txt = (await page.textContent('.okt-step-count')).trim();
  const m = /^(\d+)\. \/ (\d+) lépés$/.exec(txt);
  return m ? { index: Number(m[1]), total: Number(m[2]) } : { index: 0, total: 0, txt };
};
const stepperButton = (page, label) => page.locator('.okt-stepper-buttons button', { hasText: label });
const paramInputs = (page) => page.locator('.okt-params input');

// Végigléptetés a „Következő ›” gombbal; visszaadja a bejárt lépések számát.
async function stepToEnd(page) {
  const next = stepperButton(page, 'Következő');
  let guard = 0;
  while (!(await next.isDisabled()) && guard < 80) {
    const before = (await stepCount(page)).index;
    await next.click();
    const after = (await stepCount(page)).index;
    if (after !== before + 1) return { ok: false, reason: `a lépésszámláló ${before} → ${after}` };
    guard += 1;
  }
  return { ok: true, clicks: guard };
}

// Egy adatállapot (alap / saját / véletlen) ellenőrzése: lépésszám, az utolsó lépés szövege és
// az összefoglaló egyezik a motor kimenetével.
async function checkData(page, sub, tag, what, fromSample) {
  const text = await page.inputValue('.okt-textarea');
  const values = [];
  for (let i = 0; i < (sub.params ?? 0); i++) values.push(Number(await paramInputs(page).nth(i).inputValue()));
  const tasks = parseTasks(text, sub.priority);
  const { explained, resultLines } = expectedExplain(sub, tasks, values, fromSample);

  const first = await stepCount(page);
  assert(first.index === 1 && first.total === explained.steps.length,
    `${tag} ${sub.chip} ${what}: ${first.index}. / ${first.total} lépés (motor: ${explained.steps.length})`);
  const walk = await stepToEnd(page);
  assert(walk.ok, `${tag} ${sub.chip} ${what}: végigléptetés ${walk.ok ? `(${walk.clicks} kattintás)` : walk.reason}`);
  const lines = await page.$$eval('.okt-step .okt-lines li', (ls) => ls.map((l) => l.textContent.trim()));
  const last = explained.steps[explained.steps.length - 1];
  assert(JSON.stringify(lines) === JSON.stringify(last.lines),
    `${tag} ${sub.chip} ${what}: az utolsó lépés magyarázata egyezik${JSON.stringify(lines) === JSON.stringify(last.lines) ? '' : `\n     UI:    ${JSON.stringify(lines)}\n     motor: ${JSON.stringify(last.lines)}`}`);
  const resLines = await page.$$eval('.okt-final .okt-result-line', (ls) => ls.map((l) => l.textContent.trim()));
  assert(JSON.stringify(resLines) === JSON.stringify(resultLines),
    `${tag} ${sub.chip} ${what}: összefoglaló egyezik${JSON.stringify(resLines) === JSON.stringify(resultLines) ? '' : `\n     UI:    ${JSON.stringify(resLines)}\n     motor: ${JSON.stringify(resultLines)}`}`);
  const finalLines = await page.$$eval('.okt-final .okt-lines li', (ls) => ls.map((l) => l.textContent.trim()));
  assert(JSON.stringify(finalLines) === JSON.stringify(explained.final.lines),
    `${tag} ${sub.chip} ${what}: időjellemzők egyeznek`);
  assert(await noOverflow(page), `${tag} ${sub.chip} ${what}: nincs vízszintes túlcsordulás`);
}

// --- Lapcsere-altémák (FEAT-002): chip, algoritmus, opciók a számmezőkből (frames, [lockSteps]) ---
const PAGING_SUBTOPICS = [
  { chip: 'FIFO', algorithm: 'fifo', options: () => ({}), faults: 15 },
  { chip: 'LRU', algorithm: 'lru', options: () => ({}), faults: 12 },
  { chip: 'OPT', algorithm: 'opt', options: () => ({}), faults: 9 },
  { chip: 'Óra (clock)', algorithm: 'clock', sampleId: '2020-zh-13', options: () => ({ loadSetsRefBit: false }), rules: true },
  { chip: 'LRU egy használt-bittel', algorithm: 'lru', sampleId: '2025-zh-13', options: () => ({}) },
  { chip: 'Tárba fagyasztás', algorithm: 'lru', sampleId: '2023-pzh-14', options: (v) => ({ lockSteps: v[1] }), rules: true, lockSteps: 3 },
  { chip: 'Bélády-anomália', algorithm: 'fifo', options: () => ({}), belady: true, faults: 9 },
].map((sub) => ({ ...sub, checkData: checkPagingData, own: '1 2 3 4 1 2 5 1 2 3 4 5 0 1' }));

// A lapcsere-FinalView záró sorai (a lapcsere.jsx finalLines-ával azonos szöveg).
function pagingFinalLines(result, refs, frames, belady) {
  const lines = [`Találatok: ${result.hits}, laphiba-arány: ${Math.round((result.faults / refs.length) * 100)}%.`];
  if (result.unserved > 0) lines.push(`Kiszolgálatlan kérés (*): ${result.unserved}; ez is laphibának számít, de a lap nem kerül be.`);
  if (belady) {
    const more = fifo(refs, frames + 1).faults;
    lines.push(
      more > result.faults
        ? `Bélády-anomália: ${frames + 1} kerettel ${more} laphiba lenne, több, mint ${frames} kerettel (${result.faults}).`
        : `${frames + 1} kerettel ${more} laphiba lenne, ez nem több, mint ${frames} kerettel (${result.faults}): itt nincs anomália.`,
    );
  }
  return lines;
}

async function checkPagingData(page, sub, tag, what) {
  const refs = (await page.inputValue('.okt-textarea')).split(/[\s,;]+/).filter(Boolean).map(Number);
  const values = [];
  const n = await paramInputs(page).count();
  for (let i = 0; i < n; i++) values.push(Number(await paramInputs(page).nth(i).inputValue()));
  const frames = values[0];
  const result = PAGERS[sub.algorithm].fn(refs, frames, { ...sub.options(values), trace: true });
  const explained = explainPaging(refs, frames, result);
  const resultLines = [`Betöltés: ${explained.final.codes.join(' ')}`, `Laphibák: ${explained.final.faults}`];

  const first = await stepCount(page);
  assert(first.index === 1 && first.total === explained.steps.length && first.total === refs.length,
    `${tag} ${sub.chip} ${what}: ${first.index}. / ${first.total} lépés (motor: ${explained.steps.length})`);
  const walk = await stepToEnd(page);
  assert(walk.ok, `${tag} ${sub.chip} ${what}: végigléptetés ${walk.ok ? `(${walk.clicks} kattintás)` : walk.reason}`);
  const lines = await page.$$eval('.okt-step .okt-lines li', (ls) => ls.map((l) => l.textContent.trim()));
  const last = explained.steps[explained.steps.length - 1];
  const same = JSON.stringify(lines) === JSON.stringify(last.lines);
  assert(same, `${tag} ${sub.chip} ${what}: az utolsó lépés magyarázata egyezik${same ? '' : `\n     UI:    ${JSON.stringify(lines)}\n     motor: ${JSON.stringify(last.lines)}`}`);
  const title = (await page.textContent('.okt-step h3')).trim();
  assert(title === last.title, `${tag} ${sub.chip} ${what}: lépéscím „${title}”`);
  const cols = await page.$$eval('.okt-step .okt-paging-table thead th', (th) => th.length - 1);
  const codeRow = await page.$$eval('.okt-step .okt-paging-table .code-row td', (td) => td.slice(1).map((t) => t.textContent.trim()));
  assert(cols === refs.length && JSON.stringify(codeRow) === JSON.stringify(explained.final.codes),
    `${tag} ${sub.chip} ${what}: a keret-tábla ${cols} oszlopa és Betöltés-sora egyezik`);
  if (sub.algorithm === 'clock') {
    const bits = await page.$$eval('.okt-step .okt-bit', (b) => b.length);
    const hand = await page.$$eval('.okt-step .okt-hand-mark', (b) => b.length);
    assert(bits > 0 && hand === 1, `${tag} ${sub.chip} ${what}: használt bitek (${bits}) és mutató (${hand}) látszik`);
  }
  const resLines = await page.$$eval('.okt-final .okt-result-line', (ls) => ls.map((l) => l.textContent.trim()));
  const sameRes = JSON.stringify(resLines) === JSON.stringify(resultLines);
  assert(sameRes, `${tag} ${sub.chip} ${what}: összefoglaló egyezik${sameRes ? '' : `\n     UI:    ${JSON.stringify(resLines)}\n     motor: ${JSON.stringify(resultLines)}`}`);
  if (what === 'alappélda' && sub.faults !== undefined) {
    assert(result.faults === sub.faults, `${tag} ${sub.chip}: alappélda laphibái ${result.faults} (várt: ${sub.faults})`);
  }
  if (what === 'alappélda' && sub.lockSteps !== undefined) {
    assert(values[1] === sub.lockSteps, `${tag} ${sub.chip}: fagyasztás ${values[1]} lapkérés`);
  }
  const finalLines = await page.$$eval('.okt-final .okt-lines li', (ls) => ls.map((l) => l.textContent.trim()));
  assert(JSON.stringify(finalLines) === JSON.stringify(pagingFinalLines(result, refs, frames, sub.belady)),
    `${tag} ${sub.chip} ${what}: záró sorok egyeznek`);
  assert(await noOverflow(page), `${tag} ${sub.chip} ${what}: nincs vízszintes túlcsordulás`);
}

// --- Holtpont-altémák (FEAT-003): chip, a várt holtpont, kör és utolsó erőforrásművelet az alappéldán ---
const HOLTPONT_SUBTOPICS = [
  { chip: 'Lépésenkénti lefutás (ZH-szabályok)', sampleId: '2024-zh-8', rules: true, expect: { deadlock: true, cycle: ['T2', 'T3'], last: '5. kör, T2, R3', rounds: 5 } },
  { chip: 'Erőforrás-foglalási gráf és körkeresés', expect: { deadlock: true, cycle: ['T1', 'T2', 'T3'], rounds: 2 } },
].map((sub) => ({ ...sub, algorithm: 'holtpont', checkData: checkDeadlockData, own: 'T1,+R1,+R2,-R2,-R1\nT2,+R1,+R2,-R2,-R1\nT3,+R3,0,-R3' }));

async function checkDeadlockData(page, sub, tag, what) {
  const lines0 = (await page.inputValue('.okt-textarea')).split('\n').map((l) => l.trim()).filter(Boolean);
  const tasks = lines0.map((l) => parseTaskLine(toTaskLine(l)));
  const result = simulateDeadlock(tasks, { rules: 'zh', trace: true });
  const explained = explainDeadlock(tasks, result, 'zh');
  const f = explained.final;
  const op = f.lastResourceOp;
  const resultLines = [
    `Holtpont: ${f.deadlock ? 'Igen' : 'Nem'}`,
    `Körkörös várakozás: ${f.cycleTasks.length ? f.cycleTasks.join(', ') : 'nincs'}`,
    `Utolsó erőforrásművelet: ${op ? `${op.round}. kör, ${op.task}, ${op.res}` : 'nincs erőforrásművelet'}`,
  ];
  const finalLines = [f.deadlock
    ? `A rendszer a(z) ${f.rounds}. kör végén áll le; holtpontnál az utolsó erőforrásművelet a kört lezáró kérés.`
    : `A lefutás ${f.rounds} körig tart (a taszkok exitje is egy-egy kör).`];
  const resources = [...new Set(tasks.flatMap((t) => t.ops.filter((o) => o !== '0').map((o) => o.slice(1))))];

  const first = await stepCount(page);
  assert(first.index === 1 && first.total === explained.steps.length,
    `${tag} ${sub.chip} ${what}: ${first.index}. / ${first.total} lépés (motor: ${explained.steps.length})`);
  const walk = await stepToEnd(page);
  assert(walk.ok, `${tag} ${sub.chip} ${what}: végigléptetés ${walk.ok ? `(${walk.clicks} kattintás)` : walk.reason}`);
  const lines = await page.$$eval('.okt-step .okt-lines li', (ls) => ls.map((l) => l.textContent.trim()));
  const last = explained.steps[explained.steps.length - 1];
  const same = JSON.stringify(lines) === JSON.stringify(last.lines);
  assert(same, `${tag} ${sub.chip} ${what}: az utolsó kör magyarázata egyezik${same ? '' : `\n     UI:    ${JSON.stringify(lines)}\n     motor: ${JSON.stringify(last.lines)}`}`);
  const title = (await page.textContent('.okt-step h3')).trim();
  assert(title === last.title, `${tag} ${sub.chip} ${what}: lépéscím „${title}”`);
  const svg = await page.$$eval('.okt-step .okt-rag svg', (svgs) => svgs.map((g) => {
    const r = g.getBoundingClientRect();
    return { circles: g.querySelectorAll('circle').length, rects: g.querySelectorAll('rect').length,
      bad: g.querySelectorAll('line.okt-rag-bad').length, edges: g.querySelectorAll('line').length,
      fits: r.width > 0 && r.right <= document.documentElement.clientWidth + 0.5 };
  }));
  const expEdges = Object.keys(last.owner).filter((r) => last.owner[r] !== undefined).length
    + Object.values(last.waitingFor).filter((r) => r !== undefined).length;
  const g = svg[0] || {};
  assert(svg.length === 1 && g.circles === tasks.length && g.rects === resources.length && g.edges === expEdges
    && g.bad === (last.cycle ? last.cycle.length * 2 : 0) && g.fits,
    `${tag} ${sub.chip} ${what}: a gráf látszik (${JSON.stringify(g)}, várt élek: ${expEdges}, kör: ${JSON.stringify(last.cycle)})`);
  const rows = await page.$$eval('.okt-step .okt-dl-table', (ts) => ts.map((t) => t.querySelectorAll('tbody tr').length));
  assert(JSON.stringify(rows) === JSON.stringify([tasks.length, resources.length]), `${tag} ${sub.chip} ${what}: a táblázatok sorai ${JSON.stringify(rows)}`);
  const resLines = await page.$$eval('.okt-final .okt-result-line', (ls) => ls.map((l) => l.textContent.trim()));
  const sameRes = JSON.stringify(resLines) === JSON.stringify(resultLines);
  assert(sameRes, `${tag} ${sub.chip} ${what}: összefoglaló egyezik${sameRes ? '' : `\n     UI:    ${JSON.stringify(resLines)}\n     motor: ${JSON.stringify(resultLines)}`}`);
  const fl = await page.$$eval('.okt-final .okt-lines li', (ls) => ls.map((l) => l.textContent.trim()));
  assert(JSON.stringify(fl) === JSON.stringify(finalLines), `${tag} ${sub.chip} ${what}: záró sor egyezik`);
  if (what === 'alappélda') {
    const e = sub.expect;
    assert(f.deadlock === e.deadlock && JSON.stringify(f.cycleTasks) === JSON.stringify(e.cycle) && f.rounds === e.rounds
      && (!e.last || resultLines[2].endsWith(e.last)),
      `${tag} ${sub.chip}: alappélda holtpont ${f.deadlock}, kör ${f.cycleTasks.join(', ')}, ${f.rounds} kör`);
  }
  assert(await noOverflow(page), `${tag} ${sub.chip} ${what}: nincs vízszintes túlcsordulás`);
}

// Az óra és a fagyasztás altéma ZH-szabály + tankönyvi eltérés doboza és a források.
async function checkRules(page, sub, tag) {
  const rule = (await page.textContent('.okt-sub-intro .okt-rule')) || '';
  const src = (await page.textContent('.okt-sub-intro .okt-sources')) || '';
  assert(rule.includes('ZH-szabály:') && rule.includes('Tankönyvi eltérés:') && /Ea0\d, \d+/.test(src),
    `${tag} ${sub.chip}: ZH-szabály, tankönyvi eltérés és forrás („${src.trim()}”)`);
}

async function checkSubtopic(page, sub, tag, { full }) {
  const check = sub.checkData ?? checkData;
  await page.locator('.okt-subs .chip', { hasText: sub.chip }).first().click();
  if (sub.rules) await checkRules(page, sub, tag);
  await check(page, sub, tag, 'alappélda', true);

  // „Előző” visszalép
  const before = await stepCount(page);
  await stepperButton(page, 'Előző').click();
  const after = await stepCount(page);
  assert(after.index === before.index - 1, `${tag} ${sub.chip}: „‹ Előző” visszalép (${before.index} → ${after.index})`);
  if (!full) return;

  // „Lejátszás” léptet
  if (!(await stepperButton(page, 'Első').isDisabled())) await stepperButton(page, 'Első').click();
  await stepperButton(page, 'Lejátszás').click();
  // a lejátszás 1,2 s-onként lép (Stepper.jsx); az órát előretekerjük, hogy ne kelljen kivárni
  await page.clock.runFor(1300);
  await page.waitForFunction(() => !/^1\./.test(document.querySelector('.okt-step-count')?.textContent.trim() ?? ''),
    null, { timeout: 3000 }).catch(() => {});
  const played = await stepCount(page);
  assert(played.index > 1, `${tag} ${sub.chip}: „Lejátszás” léptet (${played.index}. lépés)`);
  if (await stepperButton(page, 'Szünet').count()) await stepperButton(page, 'Szünet').click();

  // Saját adat
  const own = sub.own ?? (sub.priority ? 'T1 0 4 2\nT2 1 3 1\nT3 3 2 3' : 'T1 0 4\nT2 1 3\nT3 3 2');
  await page.fill('.okt-textarea', own);
  await page.click('button:has-text("Újragenerálás")');
  await check(page, sub, tag, 'saját adat', false);

  // Bélády: a keretszám 4-re állítva ugyanaz a sor 10 laphibát ad
  if (sub.belady) {
    await page.click('button:has-text("Véletlen példa")');
    const note = ((await page.textContent('.okt-note').catch(() => '')) || '').trim();
    const refs = (await page.inputValue('.okt-textarea')).split(/\s+/).filter(Boolean).map(Number);
    const anomalous = fifo(refs, 4).faults > fifo(refs, 3).faults;
    assert(/anomáliás sorozat|Nem találtam/.test(note) && (anomalous || note.startsWith('Nem találtam')),
      `${tag} ${sub.chip}: a véletlen sorozat anomáliás (${note})`);
    await check(page, sub, tag, 'véletlen adat', false);
    await page.locator('.okt-subs .chip', { hasText: sub.chip }).first().click();
    await paramInputs(page).first().fill('4');
    await check(page, sub, tag, '4 kerettel', false);
    return;
  }

  // Véletlen példa
  await page.click('button:has-text("Véletlen példa")');
  await check(page, sub, tag, 'véletlen adat', false);
}

async function oktato(page, tag) {
  await page.click('.nav-btn >> text=Oktató');
  await page.waitForSelector('.okt-subs .chip', { timeout: 10000 }).catch(() => {});
  assert(await page.isVisible('.okt-topics .chip.on'), `${tag} oktató: a témakörválasztó látszik`);
  await page.screenshot({ path: `${shots}/oktato-${tag}-0-nyito.png`, fullPage: true });

  for (const [i, sub] of SUBTOPICS.entries()) {
    try {
      await checkSubtopic(page, sub, tag, { full: tag === 'dark-1280' });
      if (i === 0 || i === SUBTOPICS.length - 1) {
        await page.screenshot({ path: `${shots}/oktato-${tag}-${i + 1}-${sub.algorithm}.png`, fullPage: true });
      }
    } catch (e) {
      assert(false, `${tag} ${sub.chip}: kivétel: ${e.message.split('\n')[0]}`);
    }
  }

  // Lapcsere témakör
  await page.locator('.okt-topics .chip', { hasText: 'Lapcsere' }).click();
  const active = (await page.textContent('.okt-subs .chip.on')).trim();
  assert(active === 'FIFO', `${tag} lapcsere: a témakörváltás az első altémára áll (${active})`);
  for (const [i, sub] of PAGING_SUBTOPICS.entries()) {
    try {
      await checkSubtopic(page, sub, tag, { full: tag === 'dark-1280' });
      if ([0, 3, 5, 6].includes(i)) {
        await page.screenshot({ path: `${shots}/oktato-${tag}-lapcsere-${i + 1}-${sub.algorithm}.png`, fullPage: true });
      }
    } catch (e) {
      assert(false, `${tag} ${sub.chip}: kivétel: ${e.message.split('\n')[0]}`);
    }
  }
  // hibás lapszám
  await page.locator('.okt-subs .chip', { hasText: 'FIFO' }).first().click();
  await page.fill('.okt-textarea', '1 2 x');
  await page.click('button:has-text("Újragenerálás")');
  const err = ((await page.textContent('.okt-error').catch(() => '')) || '').trim();
  assert(/Hibás lapszám/.test(err) && !(await page.isVisible('.okt-stepper')), `${tag} lapcsere hibás bemenet: „${err}”`);

  // Holtpont témakör
  await page.locator('.okt-topics .chip', { hasText: 'Holtpont' }).click();
  const hActive = (await page.textContent('.okt-subs .chip.on')).trim();
  assert(hActive === HOLTPONT_SUBTOPICS[0].chip, `${tag} holtpont: a témakörváltás az első altémára áll (${hActive})`);
  for (const [i, sub] of HOLTPONT_SUBTOPICS.entries()) {
    try {
      await checkSubtopic(page, sub, tag, { full: tag === 'dark-1280' });
      await page.screenshot({ path: `${shots}/oktato-${tag}-holtpont-${i + 1}.png`, fullPage: true });
    } catch (e) {
      assert(false, `${tag} ${sub.chip}: kivétel: ${e.message.split('\n')[0]}`);
    }
  }
  await page.locator('.okt-subs .chip', { hasText: HOLTPONT_SUBTOPICS[1].chip }).first().click();
  await page.fill('.okt-textarea', 'T1,+R1,x');
  await page.click('button:has-text("Újragenerálás")');
  const herr = ((await page.textContent('.okt-error').catch(() => '')) || '').trim();
  assert(/hibás művelet/.test(herr) && !(await page.isVisible('.okt-stepper')), `${tag} holtpont hibás bemenet: „${herr}”`);
  await page.locator('.okt-topics .chip', { hasText: 'Ütemezés' }).click();
}

// Hibás bemenet: a parse-hiba szövege megjelenik, a léptető eltűnik.
async function badInput(page, tag) {
  await page.locator('.okt-subs .chip', { hasText: 'FCFS' }).first().click();
  await page.fill('.okt-textarea', 'T1 nulla három');
  await page.click('button:has-text("Újragenerálás")');
  const err = await page.textContent('.okt-error');
  assert(/Hibás|nemnegatív|legalább/.test(err), `${tag} hibás bemenet: hibaszöveg „${err.trim()}”`);
  assert(!(await page.isVisible('.okt-stepper')), `${tag} hibás bemenet: a léptető nem látszik`);
  await page.screenshot({ path: `${shots}/oktato-${tag}-9-hiba.png`, fullPage: true });
}

// „Oldd meg magad a gyakorlóban →”: mintánál a minta töltődik be, saját adatnál a preset.
async function practiceLink(page, tag) {
  // 1) ZH-minta (SJF, 2020-zh-5)
  await page.click('.nav-btn >> text=Oktató');
  await page.waitForSelector('.okt-subs .chip', { timeout: 10000 });
  await page.locator('.okt-subs .chip', { hasText: 'SJF' }).first().click();
  await stepperButton(page, 'Utolsó').click();
  await page.click('.okt-practice-link');
  await page.waitForFunction(() => document.querySelector('.mode-toggle .chip.on')?.textContent.trim() === 'Oldd meg magad', null, { timeout: 5000 }).catch(() => {});
  const mode = (await page.textContent('.mode-toggle .chip.on')).trim();
  const sampleValue = await page.inputValue('.sample-picker select');
  assert(mode === 'Oldd meg magad' && sampleValue === '2020-zh-5',
    `${tag} oldd meg magad (minta): mód „${mode}”, minta „${sampleValue}”`);
  await page.screenshot({ path: `${shots}/oktato-${tag}-8-gyakorlo-minta.png`, fullPage: true });

  // 1b) Lapcsere ZH-minta (óra, 2020-zh-13)
  await page.click('.nav-btn >> text=Oktató');
  await page.waitForSelector('.okt-subs .chip', { timeout: 10000 });
  await page.locator('.okt-topics .chip', { hasText: 'Lapcsere' }).click();
  await page.locator('.okt-subs .chip', { hasText: 'Óra (clock)' }).first().click();
  await stepperButton(page, 'Utolsó').click();
  await page.click('.okt-practice-link');
  await page.waitForFunction(() => document.querySelector('.mode-toggle .chip.on')?.textContent.trim() === 'Oldd meg magad', null, { timeout: 5000 }).catch(() => {});
  const pmode = (await page.textContent('.mode-toggle .chip.on')).trim();
  const psample = await page.inputValue('.sample-picker select');
  assert(pmode === 'Oldd meg magad' && psample === '2020-zh-13',
    `${tag} oldd meg magad (lapcsere-minta): mód „${pmode}”, minta „${psample}”`);

  // 1c) Lapcsere saját adat (FIFO) → preset
  await page.click('.nav-btn >> text=Oktató');
  await page.waitForSelector('.okt-subs .chip', { timeout: 10000 });
  await page.locator('.okt-topics .chip', { hasText: 'Lapcsere' }).click();
  await page.fill('.okt-textarea', '1 2 3 1 4');
  await page.click('button:has-text("Újragenerálás")');
  await paramInputs(page).first().fill('4');
  await stepperButton(page, 'Utolsó').click();
  await page.click('.okt-practice-link');
  await page.waitForFunction(() => document.querySelector('.mode-toggle .chip.on')?.textContent.trim() === 'Oldd meg magad', null, { timeout: 5000 }).catch(() => {});
  const pmode2 = (await page.textContent('.mode-toggle .chip.on')).trim();
  const prefs = await page.inputValue('.controls-row input[type="text"]');
  const pframes = await page.inputValue('label:has-text("Keretek száma") input');
  const palgo = await page.inputValue('label:has-text("Algoritmus") select');
  const psample2 = await page.inputValue('.sample-picker select');
  assert(pmode2 === 'Oldd meg magad' && prefs === '1 2 3 1 4' && pframes === '4' && palgo === 'fifo' && psample2 === '',
    `${tag} oldd meg magad (lapcsere, saját adat): mód „${pmode2}”, sor „${prefs}”, ${pframes} keret, ${palgo}`);
  await page.screenshot({ path: `${shots}/oktato-${tag}-8-lapcsere-preset.png`, fullPage: true });

  // 1d) Holtpont ZH-minta (2024-zh-8)
  await page.click('.nav-btn >> text=Oktató');
  await page.waitForSelector('.okt-subs .chip', { timeout: 10000 });
  await page.locator('.okt-topics .chip', { hasText: 'Holtpont' }).click();
  await stepperButton(page, 'Utolsó').click();
  await page.click('.okt-practice-link');
  await page.waitForFunction(() => document.querySelector('.mode-toggle .chip.on')?.textContent.trim() === 'Oldd meg magad', null, { timeout: 5000 }).catch(() => {});
  const dmode = (await page.textContent('.mode-toggle .chip.on')).trim();
  const dsample = await page.inputValue('.sample-picker select');
  assert(dmode === 'Oldd meg magad' && dsample === '2024-zh-8',
    `${tag} oldd meg magad (holtpont-minta): mód „${dmode}”, minta „${dsample}”`);

  // 1e) Holtpont saját adat → preset (ZH-szabályok)
  await page.click('.nav-btn >> text=Oktató');
  await page.waitForSelector('.okt-subs .chip', { timeout: 10000 });
  await page.locator('.okt-topics .chip', { hasText: 'Holtpont' }).click();
  await page.fill('.okt-textarea', 'T1,+R1,-R1\nT2,+R2,0,-R2');
  await page.click('button:has-text("Újragenerálás")');
  await stepperButton(page, 'Utolsó').click();
  await page.click('.okt-practice-link');
  await page.waitForFunction(() => document.querySelector('.mode-toggle .chip.on')?.textContent.trim() === 'Oldd meg magad', null, { timeout: 5000 }).catch(() => {});
  const dmode2 = (await page.textContent('.mode-toggle .chip.on')).trim();
  const dtext = await page.inputValue('.deadlock-input');
  const drules = await page.inputValue('label:has-text("Szabályok") select');
  const dsample2 = await page.inputValue('.sample-picker select');
  assert(dmode2 === 'Oldd meg magad' && dtext === 'T1,+R1,-R1\nT2,+R2,0,-R2' && drules === 'zh' && dsample2 === '',
    `${tag} oldd meg magad (holtpont, saját adat): mód „${dmode2}”, szabály ${drules}, szöveg ${JSON.stringify(dtext)}`);
  await page.screenshot({ path: `${shots}/oktato-${tag}-8-holtpont-preset.png`, fullPage: true });

  // 2) Saját adat (FCFS) → preset
  await page.click('.nav-btn >> text=Oktató');
  await page.waitForSelector('.okt-subs .chip', { timeout: 10000 });
  await page.locator('.okt-subs .chip', { hasText: 'FCFS' }).first().click();
  await page.fill('.okt-textarea', 'T1 0 5\nT2 2 2');
  await page.click('button:has-text("Újragenerálás")');
  await stepperButton(page, 'Utolsó').click();
  await page.click('.okt-practice-link');
  await page.waitForFunction(() => document.querySelector('.mode-toggle .chip.on')?.textContent.trim() === 'Oldd meg magad', null, { timeout: 5000 }).catch(() => {});
  const mode2 = (await page.textContent('.mode-toggle .chip.on')).trim();
  const rows = await page.$$eval('.task-table tbody tr', (r) =>
    r.map((tr) => [...tr.querySelectorAll('input')].map((i) => i.value).join('/')),
  );
  const sample2 = await page.inputValue('.sample-picker select');
  assert(mode2 === 'Oldd meg magad' && sample2 === '' && JSON.stringify(rows) === JSON.stringify(['0/5', '2/2']),
    `${tag} oldd meg magad (saját adat): mód „${mode2}”, sorok ${JSON.stringify(rows)}`);
  await page.screenshot({ path: `${shots}/oktato-${tag}-8-gyakorlo-preset.png`, fullPage: true });
}

async function home(page, tag) {
  const cards = await page.$$eval('.card h3', (hs) => hs.map((h) => h.textContent));
  assert(cards.includes('Oktató: hogyan számoljuk?'), `${tag} kezdőlap: van Oktató kártya`);
  const own = await page.$$eval('.card p', (ps) =>
    ps.filter((p) => p.textContent.includes('„oldd meg magad” mód és korábbi ZH-feladatok')).length,
  );
  assert(own === 3, `${tag} kezdőlap: 3 számolós kártya említi az „oldd meg magad” módot (${own})`);
  await page.click('.card >> text=Oktató: hogyan számoljuk?');
  await page.waitForSelector('.okt-subs .chip', { timeout: 10000 }).catch(() => {});
  assert(await page.isVisible('.okt'), `${tag} kezdőlap: a kártya az Oktató nézetet nyitja`);
  await page.click('.nav-btn >> text=Kezdőlap');
}

async function run(viewport, theme) {
  const tag = `${theme}-${viewport.width}`;
  const page = await browser.newPage({ viewport });
  await page.addInitScript((t) => localStorage.setItem('oprezh-theme', t), theme);
  await page.clock.install(); // valós ütemben jár, de a „Lejátszás” próbája előretekerheti
  page.on('pageerror', (e) => errors.push(`${tag} pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`${tag} console: ${m.text()}`); });
  await page.goto(BASE);
  const applied = await page.evaluate(() => document.documentElement.dataset.theme || 'dark');
  assert(applied === theme, `${tag}: téma alkalmazva (${applied})`);
  for (const step of [home, oktato, badInput, practiceLink]) {
    try { await step(page, tag); } catch (e) { assert(false, `${tag} ${step.name}: kivétel: ${e.message.split('\n')[0]}`); }
  }
  await page.close();
}

try {
  for (const theme of ['dark', 'light']) {
    await run({ width: 1280, height: 900 }, theme);
    await run({ width: 375, height: 812 }, theme);
  }
} finally {
  console.log(errors.length ? `KONZOLHIBÁK:\n${errors.join('\n')}` : 'Nincs konzolhiba.');
  console.log(`Összesen: ${passed} OK, ${failed} HIBA.`);
  await browser.close();
  server.close();
}
process.exit(failed || errors.length ? 1 : 0);
