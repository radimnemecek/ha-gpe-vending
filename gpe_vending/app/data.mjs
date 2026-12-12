// Funkce pro čtení dat z GPE. Obě berou přihlášenou `page` z login().
const base = () => process.env.GPE_URL || 'https://gpe.vending.ima.cz/';

// "2 617,00" → 2617 ; "" → null
export function num(s) {
  const t = String(s ?? '').replace(/[\s ]/g, '').replace(',', '.').replace(/[^\d.-]/g, '');
  return t === '' ? null : Number(t);
}

/** Načte tabulku (hlavičky + řádky buněk) – první tabulku, jejíž hlavička obsahuje `mustHave`. */
async function readTable(page, mustHave) {
  return page.evaluate((mustHave) => {
    const t = [...document.querySelectorAll('table')].find((t) =>
      [...t.querySelectorAll('thead th')].some((th) => th.innerText.trim() === mustHave));
    if (!t) return null;
    return {
      headers: [...t.querySelectorAll('thead th')].map((th) => th.innerText.trim()),
      rows: [...t.querySelectorAll('tbody tr')].map((tr) => [...tr.cells].map((c) => c.innerText.trim())),
    };
  }, mustHave);
}

/** Počká na tabulku s danou hlavičkou. needRows=false: stačí hlavička (tabulka může být prázdná). */
async function waitForTable(page, mustHave, { timeout = 30_000, needRows = true } = {}) {
  await page.waitForFunction(([h, needRows]) => {
    const t = [...document.querySelectorAll('table')].find((t) =>
      [...t.querySelectorAll('thead th')].some((th) => th.innerText.trim() === h));
    return !!t && (!needRows || t.querySelectorAll('tbody tr').length > 0);
  }, [mustHave, needRows], { timeout });
}

/**
 * Seznam automatů z Přehledu zařízení (interní ID, UID, název, připojení, stav, poslední transakce).
 */
export async function listMachines(page) {
  await page.goto(new URL('Machines/Overview', base()).href, { waitUntil: 'domcontentloaded' });
  await waitForTable(page, 'Akronym');
  await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {});
  await page.waitForTimeout(1000);
  const rows = await page.evaluate(() => {
    const t = [...document.querySelectorAll('table')].find((t) =>
      [...t.querySelectorAll('thead th')].some((th) => th.innerText.trim() === 'Akronym'));
    const h = [...t.querySelectorAll('thead th')].map((th) => th.innerText.trim());
    return [...t.querySelectorAll('tbody tr')].map((tr) => {
      const a = tr.querySelector('a[href*="Machines/Overview/"]');
      const id = a?.getAttribute('href').match(/Machines\/Overview\/(\d+)/)?.[1];
      if (!id) return null;
      const cell = (n) => tr.cells[h.indexOf(n)]?.innerText.trim() ?? '';
      return {
        id, uid: cell('UID'), acronym: cell('Akronym'), label: cell('Označení'), name: cell('Název'),
        mode: cell('Režim'), connection: cell('Připojení'), status: cell('Stav'),
        fill: cell('Stav naplnění'),
        lastTransactionRaw: tr.cells[h.indexOf('Poslední transakce')]?.querySelector('[title]')?.getAttribute('title') ?? '',
      };
    }).filter(Boolean);
  });
  return rows.map((r) => {
    const m = r.lastTransactionRaw.match(/(\d{2})\.(\d{2})\.(\d{4}) (\d{2}):(\d{2}):(\d{2})/);
    const lastTransaction = m ? new Date(+m[3], +m[2] - 1, +m[1], +m[4], +m[5], +m[6]).toISOString() : null;
    return { ...r, fillPct: num(r.fill), lastTransaction };
  });
}

/**
 * Aktuální sklad automatu: pro každou položku stav / max a kolik % zbývá.
 * Nejdřív klikne na OBNOVIT, aby se načetla čerstvá data ze zařízení.
 * @param machineId interní ID z URL (např. 1597 v /Machines/Overview/1597)
 */
export async function getStock(page, machineId) {
  await page.goto(new URL(`Machines/Overview/${machineId}?Panel=stock`, base()).href, { waitUntil: 'domcontentloaded' });
  await waitForTable(page, 'Současný stav');

  const refresh = page.getByRole('button', { name: 'OBNOVIT' });
  if (await refresh.isVisible().catch(() => false)) {
    await refresh.click();
    await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
    await page.waitForTimeout(2500);
    await waitForTable(page, 'Současný stav');
  }

  const t = await readTable(page, 'Současný stav');
  const col = (n) => t.headers.indexOf(n);
  const [cName, cState, cCrit] = [col('Název zboží'), col('Současný stav'), col('Kritické množství')];
  // Kritické množství jen jako čisté číslo. Portál občas vykreslí tabulku posunutou a v buňce je „3 / 5“,
  // z čehož by num() udělalo 35 a skoro všechno by vypadalo jako docházející.
  const crit = (s) => (/^\d+$/.test(String(s ?? '').trim()) ? Number(s) : null);

  const items = [];
  for (const r of t.rows) {
    const name = r[cName];
    if (!name) continue;
    const m = (r[cState] || '').match(/(\d+)\s*\/\s*(\d+)/);
    if (!m) { items.push({ name, current: null, max: null, missing: null, pct: null, critical: crit(r[cCrit]), inMachine: false }); continue; }
    const current = Number(m[1]), max = Number(m[2]);
    items.push({
      name, current, max,
      missing: max - current,
      pct: max ? Math.round((current / max) * 100) : null,
      critical: crit(r[cCrit]),
      inMachine: true,
    });
  }
  // „Hlídání naplnění“ obsahuje jen zboží, kterému někdo v portálu zapnul hlídání. Skutečný obsah automatu
  // (všechny pozice) je v záložce „Zboží“ – odtud se vezme stav a kapacita, z hlídání jen kritické množství.
  try {
    await page.goto(new URL(`Machines/Overview/${machineId}?Panel=goods`, base()).href, { waitUntil: 'domcontentloaded' });
    await waitForTable(page, 'Pozice');
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {});
    const g = await readTable(page, 'Pozice');
    const norm = g.headers.map((h) => h.replace(/\s+/g, ' ').trim());
    const [gName, gState] = [norm.indexOf('Název zboží'), norm.findIndex((h) => /^Akt\b/.test(h))];
    const goods = new Map();
    for (const r of g.rows) {
      const name = r[gName];
      const m = (r[gState] || '').match(/(\d+)\s*\/\s*(\d+)/);
      if (!name || !m) continue;
      const x = goods.get(name) ?? { current: 0, max: 0 };
      x.current += Number(m[1]); x.max += Number(m[2]);
      goods.set(name, x);
    }
    if (goods.size) {
      for (const i of items) if (!goods.has(i.name)) Object.assign(i, { current: null, max: null, missing: null, pct: null, inMachine: false });
      for (const [name, { current, max }] of goods) {
        let i = items.find((x) => x.name === name);
        if (!i) items.push(i = { name, critical: null });
        Object.assign(i, { current, max, missing: max - current, pct: max ? Math.round((current / max) * 100) : null, inMachine: true });
      }
      items.sort((a, b) => a.name.localeCompare(b.name, 'cs'));
    } else console.log('Záložka Zboží u automatu nemá žádné pozice, beru jen hlídání naplnění.');
  } catch (e) {
    console.log('Záložku Zboží u automatu se nepodařilo načíst, beru jen hlídání naplnění:', e.message.split('\n')[0]);
  }

  const inMachine = items.filter((i) => i.inMachine);
  const sumCur = inMachine.reduce((a, i) => a + i.current, 0);
  const sumMax = inMachine.reduce((a, i) => a + i.max, 0);
  return {
    machineId,
    fetchedAt: new Date().toISOString(),
    totalPct: sumMax ? Math.round((sumCur / sumMax) * 100) : null,
    totalCurrent: sumCur,
    totalMax: sumMax,
    items,
  };
}

const INTERVAL_LABEL = 'Interval statistiky výdejů';

const intervalControl = (page) =>
  page.locator('.mud-input-control').filter({ has: page.locator('label', { hasText: INTERVAL_LABEL }) });

/** Text aktuálně zvoleného intervalu (např. „Dnes“). */
async function currentInterval(page) {
  const t = await intervalControl(page).innerText();
  return t.replace(INTERVAL_LABEL, '').replace(/\s+/g, ' ').trim();
}

/**
 * Nastaví interval statistik (web si pamatuje poslední volbu, proto vždy explicitně).
 * Možnosti: Dnes, Včera, Tento týden, Předchozí týden, Tento měsíc, Minulý měsíc, Tento rok, Poslední 3 dny, …
 */
export async function setSalesInterval(page, label) {
  if ((await currentInterval(page)) !== label) {
    const before = await readTable(page, 'Název zboží');
    await intervalControl(page).locator('.mud-input').click();
    const opt = page.locator('.mud-popover-open .mud-list-item').filter({ hasText: new RegExp(`^\\s*${label}\\s*$`) });
    await opt.first().click({ timeout: 10_000 });
    await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
    // počkat, až se tabulka překreslí (nebo aspoň chvíli, kdyby data byla náhodou stejná)
    await page.waitForFunction((prev) => {
      const t = [...document.querySelectorAll('table tbody')].map((b) => b.innerText).join('|');
      return t !== prev;
    }, before?.rows.flat().join('\t') ?? '', { timeout: 8_000 }).catch(() => {});
    await page.waitForTimeout(1500);
  }
  const now = await currentInterval(page);
  if (now !== label) throw new Error(`Nepodařilo se nastavit interval „${label}“ (je „${now}“).`);
}

// Předvolby portálu („Dnes“, „Tento týden“…) končí o hodinu dřív – server počítá „teď“ v UTC, ale prodeje
// eviduje v českém čase. Proto se tyto intervaly zadávají jako „Vlastní interval“ s místním časem.
const pad = (n) => String(n).padStart(2, '0');
const fmtD = (d) => `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()}`;
const fmtT = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const dayStart = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
const CUSTOM = {
  'Dnes': (now) => [dayStart(now), now],
  'Včera': (now) => { const f = dayStart(now); f.setDate(f.getDate() - 1); return [f, dayStart(now)]; },
  'Tento týden': (now) => { const f = dayStart(now); f.setDate(f.getDate() - ((f.getDay() + 6) % 7)); return [f, now]; },
  'Tento měsíc': (now) => { const f = dayStart(now); f.setDate(1); return [f, now]; },
};

/** Text rozsahu pod filtrem, např. „12.12.2026 00:00 - 12.12.2026 10:54 ~~ …“. */
const rangeText = (page) => page.evaluate(() => [...document.querySelectorAll('*')]
  .map((e) => (e.childNodes.length === 1 && e.firstChild.nodeType === 3 ? e.textContent.trim() : ''))
  .find((s) => /^\d{2}\.\d{2}\.\d{4} \d{2}:\d{2} - /.test(s)) || '');

async function setCustomRange(page, from, to) {
  const want = `${fmtD(from)} ${fmtT(from)} - ${fmtD(to)} ${fmtT(to)}`;
  if ((await currentInterval(page)) === 'Vlastní interval' && (await rangeText(page)).startsWith(want)) return;
  const before = await readTable(page, 'Název zboží');
  if ((await currentInterval(page)) !== 'Vlastní interval') {
    await intervalControl(page).locator('.mud-input').click();
    await page.locator('.mud-popover-open .mud-list-item').filter({ hasText: /^\s*Vlastní interval\s*$/ }).first().click({ timeout: 10_000 });
    await page.waitForTimeout(800);
  }
  // Dialog „Intervaly k porovnání“ se otevírá ikonou kalendáře vpravo v poli intervalu.
  if (!(await page.locator('.mud-dialog').count())) {
    await page.locator('button').filter({ has: page.locator('svg path[d^="M12,22H5"]') }).first().click();
  }
  const dlg = page.locator('.mud-dialog');
  await dlg.waitFor({ timeout: 10_000 });
  const inputs = dlg.locator('input[type=text]');
  const vals = [fmtD(from), fmtT(from), fmtD(to), fmtT(to)];
  for (let i = 0; i < 4; i++) { await inputs.nth(i).fill(vals[i]); await inputs.nth(i).press('Tab'); await page.waitForTimeout(150); }
  await dlg.getByRole('button', { name: 'OK' }).click();
  await dlg.waitFor({ state: 'detached', timeout: 10_000 }).catch(() => {});
  await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
  await page.waitForFunction((prev) => [...document.querySelectorAll('table tbody')].map((b) => b.innerText).join('|') !== prev,
    before?.rows.flat().join('\t') ?? '', { timeout: 8_000 }).catch(() => {});
  await page.waitForTimeout(1500);
  const got = await rangeText(page);
  if (!got.startsWith(want)) throw new Error(`Nepodařilo se nastavit vlastní interval ${want} (je „${got}“).`);
}

/** Dnešní prodeje – zkratka pro getSales(page, 'Dnes'). */
export const getTodaySales = (page) => getSales(page, 'Dnes');

/** Prodeje za jeden interval (viz getSalesMulti). */
export async function getSales(page, interval = 'Dnes') {
  return (await getSalesMulti(page, [interval]))[interval];
}

/**
 * Prodeje ze Statistik prodejů za víc intervalů na jedno otevření stránky.
 * Vrací { [interval]: souhrn za každé zařízení + položky (počet ks, Kč) }.
 * Web si pamatuje poslední zvolený interval – dej 'Dnes' na konec seznamu, ať zůstane nastavený.
 */
export async function getSalesMulti(page, intervals) {
  await page.goto(new URL('Machines/SalesStatistics', base()).href, { waitUntil: 'domcontentloaded' });
  // Tabulka může být prázdná (dnes zatím žádný prodej) – čekat jen na hlavičku.
  await waitForTable(page, 'Název zboží', { needRows: false });
  await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {});
  await page.waitForTimeout(2000);
  const out = {};
  for (const interval of intervals) {
    if (CUSTOM[interval]) await setCustomRange(page, ...CUSTOM[interval](new Date()));
    else await setSalesInterval(page, interval);
    out[interval] = parseSales(await readTable(page, 'Název zboží'), interval);
  }
  return out;
}

function parseSales(t, interval) {
  const h = t.headers;
  const cDev = h.indexOf('Zařízení'), cName = h.indexOf('Název zboží'), cCount = h.indexOf('Počet');
  const cSum = h.indexOf('Suma ceny ze zařízení');
  if (cDev < 0 || cCount < 0 || cSum < 0) {
    throw new Error(`Neočekávané sloupce statistik (zkontroluj Úroveň 1 = Zařízení): ${h.join(', ')}`);
  }

  const machines = [];
  let cur = null;
  for (const r of t.rows) {
    if (r[cDev]) { // souhrnný řádek zařízení
      cur = { machine: r[cDev], count: num(r[cCount]) ?? 0, revenue: num(r[cSum]) ?? 0, items: [] };
      machines.push(cur);
    } else if (r[cName] && cur) {
      cur.items.push({ name: r[cName], count: num(r[cCount]) ?? 0, revenue: num(r[cSum]) ?? 0 });
    }
  }
  return {
    interval,
    date: new Date().toLocaleDateString('sv-SE'),
    fetchedAt: new Date().toISOString(),
    totalCount: machines.reduce((a, m) => a + m.count, 0),
    totalRevenue: machines.reduce((a, m) => a + m.revenue, 0),
    machines,
  };
}

/**
 * Doplnění automatu (stránka Zařízení → Doplnění): nejnovější záznamy s rozpisem zboží.
 * Rozpis se na webu ukáže až po rozkliknutí řádku, proto se rozklikávají jen záznamy,
 * které ještě neznáme: `known` = { "čas|zařízení|dávka": kolik takových záznamů už máme }.
 * Vrací [{ cas: 'YYYY-MM-DDTHH:MM', zarizeni, davka, polozky: [{ nazev, doplneno, odebrano }] }].
 */
/** Katalog zboží (Zboží → Katalog zboží): názvy všech položek, i těch, které právě nejsou v žádné spirále. */
export async function getCatalog(page) {
  await page.goto(new URL('Goods/Catalog', base()).href, { waitUntil: 'domcontentloaded' });
  await waitForTable(page, 'Název');
  await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {});
  await page.waitForTimeout(1000);
  const all = new Set();
  // Katalog bývá na jedné stránce; kdyby měl stránkování, projde se až 40 stran.
  for (let i = 0; i < 40; i++) {
    const names = await page.evaluate(() => {
      const t = [...document.querySelectorAll('table')].find((t) => [...t.querySelectorAll('thead th')].some((th) => th.innerText.trim() === 'Název'));
      return [...t.querySelectorAll(':scope > tbody > tr')].map((tr) => (tr.children[0]?.innerText ?? '').replace(/\s+/g, ' ').trim()).filter(Boolean);
    });
    const before = all.size;
    names.forEach((n) => all.add(n));
    const next = page.locator('.mud-table-pagination button[aria-label="Next page"]').first();
    if (!(await next.count()) || (await next.isDisabled()) || all.size === before) break;
    await next.click();
    await page.waitForTimeout(1200);
  }
  return [...all];
}

export async function getRefills(page, known = {}) {
  await page.goto(new URL('Machines/Refills', base()).href, { waitUntil: 'domcontentloaded' });
  await waitForTable(page, 'Číslo dávky', { needRows: false });
  await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {});
  await page.waitForTimeout(1500);
  const read = () => page.evaluate(() => {
    const t = [...document.querySelectorAll('table')].find((t) =>
      [...t.querySelectorAll(':scope > thead th')].some((th) => th.innerText.trim() === 'Číslo dávky'));
    if (!t) return [];
    const h = [...t.querySelectorAll(':scope > thead th')].map((th) => th.innerText.trim());
    const out = [];
    const trs = [...t.querySelectorAll(':scope > tbody > tr')];
    trs.forEach((tr, i) => {
      if (tr.cells.length < 4) return; // řádek s rozpisem
      const cell = (n) => tr.cells[h.indexOf(n)]?.innerText.trim() ?? '';
      const next = trs[i + 1];
      const inner = next && next.cells.length === 1 ? next.querySelector('table') : null;
      let polozky = null;
      if (inner) {
        const ih = [...inner.querySelectorAll('thead th')].map((th) => th.innerText.trim());
        polozky = [...inner.querySelectorAll('tbody tr')].map((r) => ({
          nazev: r.cells[ih.indexOf('Název zboží')]?.innerText.trim() ?? '',
          doplneno: r.cells[ih.indexOf('Doplněno')]?.innerText.trim() ?? '',
          odebrano: r.cells[ih.indexOf('Odebráno')]?.innerText.trim() ?? '',
        }));
      }
      out.push({ index: out.length, casRaw: cell('Datum a čas'), zarizeni: cell('Zařízení'), davka: cell('Číslo dávky'), polozky });
    });
    return out;
  });
  const toIso = (s) => { const m = s.match(/(\d{2})\.(\d{2})\.(\d{4}) (\d{2}):(\d{2})/); return m ? `${m[3]}-${m[2]}-${m[1]}T${m[4]}:${m[5]}` : null; };
  const key = (r) => `${toIso(r.casRaw)}|${r.zarizeni}|${r.davka}`;
  let rows = (await read()).filter((r) => toIso(r.casRaw));
  const count = {};
  for (const r of rows) count[key(r)] = (count[key(r)] ?? 0) + 1;
  const wanted = rows.filter((r) => count[key(r)] !== (known[key(r)] ?? 0));
  // Označit hlavní řádky tabulky, ať se dají spolehlivě najít i po rozbalení rozpisů.
  await page.evaluate(() => {
    const t = [...document.querySelectorAll('table')].find((t) => [...t.querySelectorAll(':scope > thead th')].some((th) => th.innerText.trim() === 'Číslo dávky'));
    [...t.querySelectorAll(':scope > tbody > tr')].filter((tr) => tr.cells.length >= 4).forEach((tr, i) => tr.setAttribute('data-gpe-row', i));
  });
  for (const r of wanted) {
    if (r.polozky) continue;
    await page.locator(`tr[data-gpe-row="${r.index}"] > td:first-child button`).click({ timeout: 10_000 });
    await page.waitForFunction((i) => {
      const t = [...document.querySelectorAll('table')].find((t) => [...t.querySelectorAll(':scope > thead th')].some((th) => th.innerText.trim() === 'Číslo dávky'));
      const main = [...t.querySelectorAll(':scope > tbody > tr')].filter((tr) => tr.cells.length >= 4)[i];
      const next = main?.nextElementSibling;
      return !!next && next.cells.length === 1 && !!next.querySelector('table tbody tr');
    }, r.index, { timeout: 10_000 });
  }
  if (wanted.length) rows = (await read()).filter((r) => toIso(r.casRaw));
  const want = new Set(wanted.map((r) => r.index));
  return rows.filter((r) => want.has(r.index) && r.polozky).map((r) => ({
    cas: toIso(r.casRaw), zarizeni: r.zarizeni, davka: r.davka,
    polozky: r.polozky.filter((p) => p.nazev && p.nazev !== 'Název zboží').map((p) => ({ nazev: p.nazev, doplneno: num(p.doplneno) ?? 0, odebrano: Math.abs(num(p.odebrano) ?? 0) })),
  }));
}
