// Hlavní běh: přihlásit → sklad (všechny automaty) → dnešní prodeje → uložit + vypsat, co dochází.
// Výstup: out/data/latest.json, out/data/<datum_čas>.json, out/data/stock-latest.csv, out/data/sales-latest.csv
import { mkdir, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { login, OUT } from './gpe_vending/app/gpe.mjs';
import { getStock, getTodaySales } from './gpe_vending/app/data.mjs';

const machineIds = (process.env.GPE_MACHINE_IDS || '1597').split(',').map((s) => s.trim()).filter(Boolean);
const lowPct = Number(process.env.GPE_LOW_PCT || 30);
const DIR = OUT + 'data/';

const csv = (rows) => rows.map((r) => r.map((v) => {
  const s = v == null ? '' : String(v);
  return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}).join(';')).join('\n') + '\n';

const { browser, page } = await login();
let stock = [], sales;
try {
  for (const id of machineIds) stock.push(await getStock(page, id));
  sales = await getTodaySales(page);
} finally {
  await browser.close();
}

// Co dochází: prázdné, pod limitem %, nebo pod kritickým množstvím (pokud je v systému nastavené).
const low = stock.flatMap((s) => s.items
  .filter((i) => i.inMachine && (i.current === 0 || i.pct <= lowPct || (i.critical > 0 && i.current <= i.critical)))
  .map((i) => ({ machineId: s.machineId, ...i })))
  .sort((a, b) => a.pct - b.pct);

const result = { fetchedAt: new Date().toISOString(), lowPct, low, stock, sales };

await mkdir(DIR, { recursive: true });
const stamp = result.fetchedAt.slice(0, 16).replace(/[:T]/g, '-');
await writeFile(`${DIR}latest.json`, JSON.stringify(result, null, 2));
await writeFile(`${DIR}${stamp}.json`, JSON.stringify(result, null, 2));
await writeFile(`${DIR}stock-latest.csv`, '﻿' + csv([
  ['automat', 'zbozi', 'stav', 'max', 'chybi', 'zbyva_pct'],
  ...stock.flatMap((s) => s.items.filter((i) => i.inMachine).map((i) => [s.machineId, i.name, i.current, i.max, i.missing, i.pct])),
]));
await writeFile(`${DIR}sales-latest.csv`, '﻿' + csv([
  ['datum', 'automat', 'zbozi', 'pocet', 'trzba_kc'],
  ...sales.machines.flatMap((m) => m.items.map((i) => [sales.date, m.machine, i.name, i.count, i.revenue])),
]));

// ---- výpis ----
const kc = (n) => n.toLocaleString('cs-CZ', { minimumFractionDigits: 0, maximumFractionDigits: 2 }) + ' Kč';
for (const s of stock) console.log(`\nSklad automatu ${s.machineId}: ${s.totalCurrent}/${s.totalMax} ks (${s.totalPct} %)`);
console.log(`\nDochází (≤ ${lowPct} % nebo prázdné): ${low.length ? '' : 'nic 👍'}`);
for (const i of low) console.log(`  ${String(i.pct).padStart(3)} %  ${i.name}  (${i.current}/${i.max}, doplnit ${i.missing})`);
console.log(`\nDnešní prodeje (${sales.date}): ${sales.totalCount} ks, ${kc(sales.totalRevenue)}`);
for (const m of sales.machines) {
  console.log(`  ${m.machine}: ${m.count} ks, ${kc(m.revenue)}`);
  for (const i of [...m.items].sort((a, b) => b.revenue - a.revenue)) console.log(`     ${String(i.count).padStart(3)} ks  ${kc(i.revenue).padStart(10)}  ${i.name}`);
}
console.log(`\nUloženo do ${DIR}`);

// Volitelně notifikace na Macu (GPE_NOTIFY=1 v .env).
if (process.env.GPE_NOTIFY === '1' && low.length) {
  const text = low.slice(0, 6).map((i) => `${i.name} ${i.pct}%`).join(', ') + (low.length > 6 ? ` +${low.length - 6}` : '');
  execFile('osascript', ['-e', `display notification ${JSON.stringify(text)} with title "Automat: dochází ${low.length} položek"`]);
}
