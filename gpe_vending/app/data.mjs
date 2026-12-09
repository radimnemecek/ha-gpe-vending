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

  const items = [];
  for (const r of t.rows) {
    const name = r[cName];
    if (!name) continue;
    const m = (r[cState] || '').match(/(\d+)\s*\/\s*(\d+)/);
    if (!m) { items.push({ name, current: null, max: null, missing: null, pct: null, critical: num(r[cCrit]), inMachine: false }); continue; }
    const current = Number(m[1]), max = Number(m[2]);
    items.push({
      name, current, max,
      missing: max - current,
      pct: max ? Math.round((current / max) * 100) : null,
      critical: num(r[cCrit]),
      inMachine: true,
    });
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
    await setSalesInterval(page, interval);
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
