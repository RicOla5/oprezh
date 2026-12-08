// Böngészős végigpróba a számolós gyakorlókhoz (ütemezés, lapcsere, holtpont): mintabetöltés,
// „Oldd meg magad” helyes és hibás bevitellel, „Kész megoldás” mód; sötét/világos téma, 1280/375 px.
// Használat: node tests/e2e/szamolos-test.mjs <docs> <shots>
// A docs/ mappát /oprezh/ alatt szolgálja ki ugyanebben a folyamatban. Hibás állítás, konzolhiba
// vagy pageerror esetén 1-es kilépési kóddal ér véget.
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { chromium } from 'playwright';

const root = process.argv[2];
const shots = process.argv[3];
if (!root || !shots) {
  console.error('Használat: node szamolos-test.mjs <docs mappa> <képernyőkép-mappa>');
  process.exit(2);
}
await mkdir(shots, { recursive: true });
const PORT = Number(process.env.E2E_PORT || 4177);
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
const score = async (page, scope = '') => (await page.textContent(`${scope} .result-score`.trim())).trim();

async function home(page, tag) {
  const cards = await page.$$eval('.card p', (ps) => ps.map((p) => p.textContent));
  const n = cards.filter((t) => t.includes('„oldd meg magad” mód és korábbi ZH-feladatok')).length;
  assert(n === 3, `${tag} kezdőlap: 3 számolós kártya említi az „oldd meg magad” módot (${n})`);
  assert(await noOverflow(page), `${tag} kezdőlap: nincs vízszintes túlcsordulás`);
  await page.screenshot({ path: `${shots}/szamolos-${tag}-0-kezdolap.png`, fullPage: true });
}

// --- Ütemezés: 2025 ZH 1. kérdés ---
async function enterTokens(page, seq) {
  // üres válasznál a gomb le van tiltva; a click ilyenkor 30 s-ig várna rá
  const clear = page.locator('.token-tool', { hasText: 'Törlés' });
  if (await clear.isEnabled()) await clear.click();
  for (const t of seq) await page.locator('.token-btn').getByText(t, { exact: true }).first().click();
}
async function scheduling(page, tag) {
  await page.click('.nav-btn >> text=Ütemezés');
  await page.selectOption('.sample-picker select', '2025-zh-1');
  await page.click('.mode-toggle >> text=Oldd meg magad');

  await enterTokens(page, ['[0,0,2]', '[1,1,3]', '[1,2,2]', '[1,2,3]', '[0,0,2]', '[0,2,3]']);
  await page.click('button >> text=Ellenőrzés');
  const s1 = await score(page);
  assert(s1 === '6 / 6 mező helyes', `${tag} ütemezés 2025-zh-1: helyes sorrend → ${s1}`);
  await page.screenshot({ path: `${shots}/szamolos-${tag}-1-utemezes-helyes.png`, fullPage: true });

  // a Moodle-ben beadott (részben hibás) válasz: az 5–6. hely piros
  await enterTokens(page, ['[0,0,2]', '[1,1,3]', '[1,2,2]', '[1,2,3]', '[0,2,3]', '[0,0,2]']);
  await page.click('button >> text=Ellenőrzés');
  const s2 = await score(page);
  const marks = await page.$$eval('.token-answer .token', (els) => els.map((e) => e.classList.contains('bad')));
  assert(s2 === '4 / 6 mező helyes', `${tag} ütemezés: hibás sorrend → ${s2}`);
  assert(JSON.stringify(marks) === JSON.stringify([false, false, false, false, true, true]),
    `${tag} ütemezés: piros helyek ${JSON.stringify(marks)}`);
  await page.click('button >> text=Megoldás megmutatása');
  assert(await page.isVisible('.gantt'), `${tag} ütemezés: a megoldás megmutatása után van Gantt`);
  await page.screenshot({ path: `${shots}/szamolos-${tag}-1-utemezes-hibas.png`, fullPage: true });

  await page.click('.mode-toggle >> text=Kész megoldás');
  await page.click('button.primary >> text=Megoldás');
  const rows = await page.$$eval('.metrics-table tbody tr', (r) => r.length);
  assert(rows === 5 && (await page.isVisible('.gantt')), `${tag} ütemezés kész megoldás: Gantt + ${rows} soros tábla`);
  await page.screenshot({ path: `${shots}/szamolos-${tag}-1-utemezes-kesz.png`, fullPage: true });

  await page.selectOption('.sample-picker select', '2024-zh-13');
  await page.click('button.primary >> text=Megoldás');
  const cpuRows = await page.$$eval('.gantt-cpu', (r) => r.length);
  assert(cpuRows === 2, `${tag} ütemezés 2024-zh-13: ${cpuRows} CPU-sor`);
  assert(await noOverflow(page), `${tag} ütemezés: nincs vízszintes túlcsordulás`);
}

// --- Lapcsere: 2023 ZH (1. csoport) 14. kérdés ---
const PAGING_CORRECT = ['C', 'B', '-', 'A', 'C', '*', '*', '-'];
async function fillPaging(page, codes) {
  const sels = page.locator('.question-block').first().locator('.paging-answer select');
  for (let k = 0; k < codes.length; k++) await sels.nth(k).selectOption(codes[k]);
}
async function paging(page, tag) {
  await page.click('.nav-btn >> text=Lapcsere');
  await page.selectOption('.sample-picker select', '2023-zh1-14');
  await page.click('.mode-toggle >> text=Oldd meg magad');
  const nSel = await page.locator('.question-block').first().locator('.paging-answer select').count();
  assert(nSel === 8, `${tag} lapcsere 2023-zh1-14: 8 kitöltendő cella (${nSel})`);
  await fillPaging(page, PAGING_CORRECT);
  await page.locator('.question-block').nth(1).locator('input[type=number]').fill('8');
  await page.click('button >> text=Ellenőrzés');
  const s1 = await score(page);
  assert(s1 === '9 / 9 mező helyes', `${tag} lapcsere: helyes bevitel → ${s1}`);
  await page.screenshot({ path: `${shots}/szamolos-${tag}-2-lapcsere-helyes.png`, fullPage: true });

  const wrong = [...PAGING_CORRECT]; wrong[1] = 'A';
  await fillPaging(page, wrong);
  await page.click('button >> text=Ellenőrzés');
  const s2 = await score(page);
  const bad = await page.$$eval('.question-block:first-child .paging-answer td',
    (tds) => tds.map((td, i) => (td.classList.contains('is-bad') ? i : -1)).filter((i) => i >= 0));
  assert(s2 === '8 / 9 mező helyes', `${tag} lapcsere: egy rossz cella → ${s2}`);
  // td-indexek: 0 = címke, 1..3 = a feladat által megadott, 4.. = kitöltendő; az 5. hivatkozás = 5
  assert(JSON.stringify(bad) === '[5]', `${tag} lapcsere: piros cella(k) ${JSON.stringify(bad)}`);
  await page.click('button >> text=Megoldás megmutatása');
  assert(await page.isVisible('.paging-table:not(.paging-answer)'), `${tag} lapcsere: megoldás-tábla látszik`);
  await page.screenshot({ path: `${shots}/szamolos-${tag}-2-lapcsere-hibas.png`, fullPage: true });

  await page.click('.mode-toggle >> text=Kész megoldás');
  await page.selectOption('.sample-picker select', '2023-pzh-14');
  await page.click('button.primary >> text=Megoldás');
  const tables = await page.$$eval('.paging-table', (t) => t.length);
  const codes = await page.$$eval('.code-row',
    (rs) => rs.map((r) => [...r.querySelectorAll('td')].slice(1).map((td) => td.textContent).join(' ')));
  assert(tables === 2 && codes[1] === 'A B C - A - C B A *',
    `${tag} lapcsere kész megoldás 2023-pzh-14: ${tables} tábla, fagyasztásos sor ${codes[1]}`);
  await page.screenshot({ path: `${shots}/szamolos-${tag}-2-lapcsere-kesz.png`, fullPage: true });

  await page.selectOption('.sample-picker select', '');
  await page.click('button >> text=Véletlen sorozat');
  await page.click('button.primary >> text=Megoldás');
  assert(await page.isVisible('.paging-table'), `${tag} lapcsere: saját sorozat megoldva (régi működés)`);
  assert(await noOverflow(page), `${tag} lapcsere: nincs vízszintes túlcsordulás`);
}

// --- Holtpont: 2024 ZH 8. kérdés ---
async function fillDeadlock(page, roundNo) {
  const qb = page.locator('.question-block');
  const ops = ['-R4', '+R1', '+R2', '+R3'];
  const sels = qb.nth(0).locator('.field-grid select');
  for (let k = 0; k < 4; k++) await sels.nth(k).selectOption(ops[k]);
  await qb.nth(1).locator('select').selectOption('Igen');
  for (const t of ['T2', 'T3']) await qb.nth(2).locator('label', { hasText: t }).locator('input').check();
  await qb.nth(3).locator('input[type=number]').fill(String(roundNo));
  const s3 = qb.nth(3).locator('select');
  await s3.nth(0).selectOption('T2');
  await s3.nth(1).selectOption('R3');
}
async function deadlock(page, tag) {
  await page.click('.nav-btn >> text=Holtpont');
  await page.click('button.primary >> text=Szimuláció');
  const b0 = (await page.textContent('.result-banner .result-score')).trim();
  assert(b0.includes('Holtpont'), `${tag} holtpont: Ea08 példa (régi működés) → ${b0}`);

  await page.selectOption('.sample-picker select', '2024-zh-8');
  const rulesVal = await page.locator('label', { hasText: 'Szabályok' }).locator('select').inputValue();
  assert(rulesVal === 'zh', `${tag} holtpont 2024-zh-8: ZH-szabályok beállítva (${rulesVal})`);
  await page.click('button.primary >> text=Szimuláció');
  const review = await page.$$eval('.review-answer', (e) => e.map((x) => x.textContent.trim()));
  assert(review[0] === 'T1: -R4, T2: +R1, T3: +R2, T4: +R3' && review[3] === '5. kör, T2, R3',
    `${tag} holtpont kész megoldás: ${JSON.stringify(review)}`);
  await page.screenshot({ path: `${shots}/szamolos-${tag}-3-holtpont-kesz.png`, fullPage: true });

  await page.click('.mode-toggle >> text=Oldd meg magad');
  await fillDeadlock(page, 5);
  await page.click('button >> text=Ellenőrzés');
  const s1 = await score(page, '.practice');
  assert(s1 === '9 / 9 mező helyes', `${tag} holtpont: helyes bevitel → ${s1}`);
  await page.screenshot({ path: `${shots}/szamolos-${tag}-3-holtpont-helyes.png`, fullPage: true });

  await page.locator('.question-block').nth(3).locator('input[type=number]').fill('6');
  await page.click('button >> text=Ellenőrzés');
  const s2 = await score(page, '.practice');
  const badCells = await page.$$eval('.question-block .field-cell.is-bad', (c) => c.map((x) => x.textContent.trim()));
  assert(s2 === '8 / 9 mező helyes' && badCells.length === 1 && badCells[0].startsWith('Kör'),
    `${tag} holtpont: „6. kör” → ${s2}, piros: ${JSON.stringify(badCells)}`);
  await page.click('button >> text=Megoldás megmutatása');
  assert(await page.isVisible('.steps'), `${tag} holtpont: megoldás megmutatva`);
  await page.screenshot({ path: `${shots}/szamolos-${tag}-3-holtpont-hibas.png`, fullPage: true });
  assert(await noOverflow(page), `${tag} holtpont: nincs vízszintes túlcsordulás`);
}

async function run(viewport, theme) {
  const tag = `${theme}-${viewport.width}`;
  const page = await browser.newPage({ viewport });
  await page.addInitScript((t) => localStorage.setItem('oprezh-theme', t), theme);
  page.on('pageerror', (e) => errors.push(`${tag} pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`${tag} console: ${m.text()}`); });
  await page.goto(BASE);
  const applied = await page.evaluate(() => document.documentElement.dataset.theme || 'dark');
  assert(applied === theme, `${tag}: téma alkalmazva (${applied})`);
  for (const step of [home, scheduling, paging, deadlock]) {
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
