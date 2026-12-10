// A kártyás gyakorló (igaz-hamis kérdések szakaszokban) böngészős próbája.
// Használat: node tests/e2e/flashcards-test.mjs <docs mappa> [képernyőkép-mappa]
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { chromium } from 'playwright';

const PORT = Number(process.env.E2E_PORT || 4174);
const root = process.argv[2];
if (!root) {
  console.error('Használat: node flashcards-test.mjs <docs mappa>');
  process.exit(2);
}
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css' };
const server = createServer(async (req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]).replace(/^\/oprezh/, '');
  if (p.endsWith('/')) p += 'index.html';
  try {
    const d = await readFile(normalize(join(root, p)));
    res.writeHead(200, { 'content-type': mime[extname(p)] || 'application/octet-stream' });
    res.end(d);
  } catch {
    res.writeHead(404).end();
  }
}).listen(PORT);

const browser = await chromium.launch();
const errors = [];
let failed = 0;
const check = (cond, msg) => {
  console.log(`${cond ? 'OK  ' : 'HIBA'} ${msg}`);
  if (!cond) failed++;
};

try {
  const page = await browser.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('dialog', (d) => d.accept());
  await page.goto(`http://localhost:${PORT}/oprezh/`);
  await page.click('nav >> text=Kártyák');
  const before = (await page.textContent('.fc-progress-head strong')).trim();
  check(before === 'Előrehaladás: 0%', `kezdeti állapot: ${before}`);
  await page.locator('#fc-size').fill('10');
  await page.click('text=Szakasz indítása');
  for (let i = 0; i < 10; i++) {
    const counter = (await page.textContent('.quiz-bar')).trim();
    if (!counter.includes(`${i + 1} / 10`)) check(false, `számláló a ${i + 1}. kártyánál: ${counter}`);
    await page.click('.fc-buttons >> text=IGAZ');
  }
  const score = (await page.textContent('.result-score')).trim();
  check(/\/ 10 eltalálva/.test(score), `eredmény: ${score}`);
  const items = await page.locator('.review-item').count();
  check(items === 10, `összesítő kártyánként (${items})`);
  const okCount = await page.locator('.review-item.ok').count();
  const verdicts = await page.locator('.review-item').evaluateAll((els) => els.map((e) => e.classList.contains('ok')));
  check(verdicts.every((v, i) => i === 0 || verdicts[i - 1] <= v), 'összesítő: a hibás kártyák vannak elöl');
  const nextButtons = await page.locator('button:has-text("Következő szakasz")').count();
  check(nextButtons === 2, `„Következő szakasz” gomb felül és alul is (${nextButtons})`);
  const stat = await page.locator('.fc-card-stat').first().textContent();
  check(/Eddig [01]× eltalálva/.test(stat), `kártyastatisztika: ${stat.trim()}`);
  await page.click('text=Vissza a kártyákhoz');
  await page.reload();
  await page.click('nav >> text=Kártyák');
  const saved = await page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('oprezh-flashcards-v1'))).length);
  check(saved === 10, `10 kártya eredménye mentve (${saved}), ebből ${okCount} eltalálva`);
  await page.click('text=Eredmények törlése');
  const after = await page.evaluate(() => localStorage.getItem('oprezh-flashcards-v1'));
  check(after === '{}', 'eredmények törölve');
  await page.click('.chips >> text=/^Memória/');
  await page.click('text=Szakasz indítása');
  const topicLabel = (await page.textContent('.fc-card .review-topic')).trim();
  check(topicLabel.startsWith('Memória'), `témakörös szakasz: ${topicLabel}`);
  await page.click('text=Szakasz megszakítása');

  // „Csak a még nem megtanult kártyák”: a Memória témakörből 3 (különböző változatcsoportú)
  // kártya kivételével mindent megtanultnak jelölünk, a szakasz így 3 kártyás.
  const questions = JSON.parse(await readFile(new URL('../../src/data/questions.json', import.meta.url), 'utf8'));
  const mem = questions.filter((q) => q.topicLabel.startsWith('Memória'));
  const keep = new Set();
  const keepIds = [];
  for (const q of mem) {
    const k = q.variantGroup ?? q.id;
    if (keepIds.length < 3 && !keep.has(k)) {
      keep.add(k);
      keepIds.push(q.id);
    }
  }
  const learned = Object.fromEntries(
    mem.filter((q) => !keep.has(q.variantGroup ?? q.id)).map((q) => [q.id, { hits: 3, misses: 0, streak: 3 }]),
  );
  await page.evaluate((s) => localStorage.setItem('oprezh-flashcards-v1', JSON.stringify(s)), learned);
  await page.reload();
  await page.click('nav >> text=Kártyák');
  const memChip = (await page.textContent('.chips >> text=/^Memória/')).trim();
  const n = Object.keys(learned).length;
  const wantChip = ` · ${n}/${mem.length} · ${Math.round((n / mem.length) * 100)}%`;
  check(memChip.endsWith(wantChip), `témakör-számláló: ${memChip}`);
  await page.click('.chips >> text=/^Memória/');
  await page.check('.fc-only-new input');
  await page.click('text=Szakasz indítása');
  for (let i = 0; i < 3; i++) {
    const counter = (await page.textContent('.quiz-bar')).trim();
    if (!counter.includes(`${i + 1} / 3`)) check(false, `csak nem megtanult: számláló a ${i + 1}. kártyánál: ${counter}`);
    await page.click('.fc-buttons >> text=IGAZ');
  }
  const shown = await page.locator('.review-item').count();
  check(shown === 3, `csak nem megtanult: 3 kártyás szakasz (${shown})`);
  // Pontosan a meghagyott (nem megtanult) kártyák kerültek-e a szakaszba: az állításszövegek összevetése.
  const byId = new Map(questions.map((q) => [q.id, q]));
  const want = new Set(keepIds.map((id) => byId.get(id).statement.trim()));
  const got = new Set((await page.locator('.review-statement').allTextContents()).map((s) => s.trim()));
  const same = want.size === got.size && [...want].every((s) => got.has(s));
  check(same, `csak nem megtanult: a szakasz kártyái a meghagyottak (${keepIds.join(', ')})`);
} finally {
  await browser.close();
  server.close();
}
check(errors.length === 0, errors.length ? `oldalhibák: ${errors.join('; ')}` : 'nincs oldalhiba');
console.log(failed ? `${failed} HIBA` : 'Nincs hiba.');
process.exit(failed ? 1 : 0);