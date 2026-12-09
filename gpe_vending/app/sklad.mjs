// Sklad mimo automat: ručně vedené příjemky, výdejky a inventury (jen zboží + počet kusů).
// Stránka se zobrazuje v Home Assistantu přes ingress (postranní panel).
import { createServer } from 'node:http';
import { readFile, writeFile, rename } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const TYPES = { prijem: 'P', vydej: 'V', inventura: 'I' };
const INGRESS_IP = '172.30.32.2'; // odtud chodí požadavky z Home Assistantu

export async function startSklad({ file, port, open = false, log = console.log, onChange = () => {}, hooks = {} }) {
  let db = { doklady: [], zbozi: [], automat: {}, cisla: {} };
  try { db = { ...db, ...JSON.parse(await readFile(file, 'utf8')) }; } catch (e) {
    if (e.code !== 'ENOENT') throw new Error(`Soubor skladu ${file} nejde přečíst (${e.message}). Neměním ho – oprav ho nebo obnov ze zálohy.`);
  }

  let writing = Promise.resolve();
  const save = () => (writing = writing.then(async () => {
    await writeFile(file + '.tmp', JSON.stringify(db, null, 1));
    await rename(file + '.tmp', file);
  }));

  // Stav skladu = příjmy − výdeje ± inventurní rozdíly (stornované doklady se nepočítají).
  function stock() {
    const s = {};
    for (const d of db.doklady) {
      if (d.storno) continue;
      const sign = d.typ === 'vydej' ? -1 : 1;
      for (const p of d.polozky) s[p.nazev] = (s[p.nazev] ?? 0) + sign * p.ks;
    }
    return s;
  }

  // Průměrná nákupní cena bez DPH: vážený průměr jen z řádků příjemek, kde je cena vyplněná.
  function avgPrices() {
    const a = {};
    for (const d of db.doklady) {
      if (d.storno || d.typ !== 'prijem') continue;
      for (const p of d.polozky) {
        if (p.cena == null) continue;
        const x = (a[p.nazev] ??= { ks: 0, suma: 0, posledni: null, dph: null });
        x.ks += p.ks; x.suma += p.ks * p.cena; x.posledni = p.cena; x.dph = p.dph ?? null;
      }
    }
    return a;
  }
  const round2 = (n) => Math.round(n * 100) / 100;

  function overview() {
    const s = stock();
    const avg = avgPrices();
    const names = new Set([...Object.keys(db.automat), ...db.zbozi, ...Object.keys(s)]);
    return [...names].sort((a, b) => a.localeCompare(b, 'cs')).map((nazev) => ({
      nazev, sklad: s[nazev] ?? 0,
      vAutomatu: nazev in db.automat, chybi: db.automat[nazev]?.chybi ?? null,
      prumCena: avg[nazev]?.ks ? round2(avg[nazev].suma / avg[nazev].ks) : null,
      posledniCena: avg[nazev]?.posledni ?? null, posledniDph: avg[nazev]?.dph ?? null,
    }));
  }

  const summary = () => {
    const z = overview();
    return { kusu: z.reduce((a, i) => a + i.sklad, 0), polozky: z.filter((i) => i.sklad !== 0).map((i) => ({ nazev: i.nazev, ks: i.sklad, prumerna_cena: i.prumCena })) };
  };

  const fail = (msg) => Object.assign(new Error(msg), { user: true });

  function optNumber(v, what, max) {
    if (v == null || String(v).trim() === '') return null;
    const n = Number(String(v).trim().replace(/\s/g, '').replace(',', '.'));
    if (!Number.isFinite(n) || n < 0 || n > max) throw fail(`${what} není platné číslo.`);
    return n;
  }

  function createDoc(body) {
    const typ = body.typ;
    if (!TYPES[typ]) throw fail('Neznámý typ dokladu.');
    const datum = String(body.datum || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(datum) || Number.isNaN(Date.parse(datum))) throw fail('Chybí platné datum.');
    const seen = new Set();
    const s = stock();
    const polozky = [];
    for (const p of Array.isArray(body.polozky) ? body.polozky : []) {
      const nazev = String(p.nazev ?? '').trim();
      const n = Number(p.ks);
      if (!nazev || p.ks === '' || p.ks == null) continue;
      if (!Number.isInteger(n) || n < 0 || n > 100000) throw fail(`Počet kusů u „${nazev}“ musí být celé číslo.`);
      if (seen.has(nazev)) throw fail(`Zboží „${nazev}“ je v dokladu dvakrát.`);
      seen.add(nazev);
      if (typ === 'inventura') {
        // Zadává se skutečný počet; do dokladu se uloží rozdíl proti vedenému stavu.
        polozky.push({ nazev, ks: n - (s[nazev] ?? 0), skutecnost: n, puvodne: s[nazev] ?? 0 });
      } else if (n > 0) {
        const line = { nazev, ks: n };
        if (typ === 'prijem') {
          // Cena (za kus bez DPH) a DPH jsou nepovinné; řádek bez ceny se do průměrné ceny nepočítá.
          const cena = optNumber(p.cena, `Cena u „${nazev}“`, 1e6);
          const dph = optNumber(p.dph, `DPH u „${nazev}“`, 100);
          if (cena != null) line.cena = Math.round(cena * 1e4) / 1e4; // 4 desetinná místa, ať sedí i cena zadaná jako celkem s DPH
          if (dph != null) line.dph = dph;
        }
        polozky.push(line);
      }
    }
    if (!polozky.length) throw fail('Doklad nemá žádnou položku s počtem kusů.');

    let replaced = null;
    if (body.nahrazuje) {
      replaced = db.doklady.find((d) => d.id === body.nahrazuje);
      if (!replaced || replaced.storno) throw fail('Opravovaný doklad neexistuje nebo už je stornovaný.');
    }
    const rok = datum.slice(0, 4);
    const key = `${TYPES[typ]}-${rok}`;
    db.cisla[key] = (db.cisla[key] ?? 0) + 1;
    const doc = {
      id: `${key}-${String(db.cisla[key]).padStart(4, '0')}`, typ, datum,
      poznamka: String(body.poznamka ?? '').trim().slice(0, 200), polozky,
      ...(typ === 'prijem' && String(body.dodavatel ?? '').trim() ? { dodavatel: String(body.dodavatel).trim().slice(0, 100) } : {}),
      vytvoreno: new Date().toISOString(), storno: null,
    };
    if (replaced) { replaced.storno = doc.vytvoreno; replaced.nahrazen = doc.id; doc.nahrazuje = replaced.id; }
    db.doklady.push(doc);
    return doc;
  }

  function csv() {
    const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const cz = (n) => (n == null ? '' : String(round2(n)).replace('.', ','));
    const rows = [['Doklad', 'Typ', 'Datum', 'Dodavatel', 'Zboží', 'Kusů', 'Cena za kus bez DPH', 'DPH %', 'Celkem bez DPH', 'Celkem s DPH', 'Poznámka', 'Stornováno'].map(q).join(';')];
    const label = { prijem: 'Příjemka', vydej: 'Výdejka', inventura: 'Inventura' };
    for (const d of db.doklady) {
      for (const p of d.polozky) {
        const ks = d.typ === 'vydej' ? -p.ks : p.ks;
        const bez = p.cena == null ? null : p.ks * p.cena;
        const s = bez == null || p.dph == null ? null : bez * (1 + p.dph / 100);
        rows.push([d.id, label[d.typ], d.datum, d.dodavatel, p.nazev, ks, cz(p.cena), cz(p.dph), cz(bez), cz(s), d.poznamka, d.storno ? 'ano' : ''].map(q).join(';'));
      }
    }
    return '﻿' + rows.join('\r\n') + '\r\n';
  }

  const page = await readFile(fileURLToPath(new URL('./sklad.html', import.meta.url)), 'utf8');

  async function readJson(req) {
    if (!/^application\/json/i.test(req.headers['content-type'] || '')) throw fail('Neplatný požadavek.');
    let raw = '';
    for await (const c of req) { raw += c; if (raw.length > 1e6) throw fail('Požadavek je příliš velký.'); }
    try { return JSON.parse(raw); } catch { throw fail('Neplatný požadavek.'); }
  }

  const server = createServer(async (req, res) => {
    const send = (code, body, type = 'application/json; charset=utf-8', extra = {}) => {
      res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', ...extra });
      res.end(typeof body === 'string' ? body : JSON.stringify(body));
    };
    const ip = (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
    if (!open && ip !== INGRESS_IP) return send(403, { chyba: 'Přístup jen přes Home Assistant.' });
    const path = new URL(req.url, 'http://x').pathname.replace(/\/+$/, '') || '/';
    try {
      if (req.method === 'GET' && path === '/') return send(200, page, 'text/html; charset=utf-8');
      if (req.method === 'GET' && path === '/api/stav') {
        const dodavatele = [...new Set(db.doklady.map((d) => d.dodavatel).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'cs'));
        return send(200, { zbozi: overview(), doklady: [...db.doklady].reverse(), dodavatele, automatStazeno: db.automatStazeno ?? null, stahovani: hooks.status?.() ?? { bezi: false, chyba: null } });
      }
      if (req.method === 'GET' && path === '/export.csv') {
        return send(200, csv(), 'text/csv; charset=utf-8', { 'Content-Disposition': 'attachment; filename="sklad-doklady.csv"' });
      }
      if (req.method === 'POST' && path === '/api/doklad') {
        const doc = createDoc(await readJson(req));
        await save(); onChange(summary());
        log(`Sklad: uložen doklad ${doc.id} (${doc.polozky.length} položek)${doc.nahrazuje ? `, nahrazuje ${doc.nahrazuje}` : ''}`);
        return send(200, { ok: true, id: doc.id });
      }
      if (req.method === 'POST' && path === '/api/storno') {
        const { id } = await readJson(req);
        const d = db.doklady.find((x) => x.id === id);
        if (!d) throw fail('Doklad neexistuje.');
        if (d.storno) throw fail('Doklad už je stornovaný.');
        d.storno = new Date().toISOString();
        await save(); onChange(summary());
        log(`Sklad: stornován doklad ${id}`);
        return send(200, { ok: true });
      }
      if (req.method === 'POST' && path === '/api/obnovit') {
        await readJson(req);
        if (!hooks.refresh) throw fail('Doplněk se ještě spouští, zkus to za chvíli.');
        hooks.refresh();
        log('Sklad: ruční načtení zboží z automatu');
        return send(200, { ok: true });
      }
      if (req.method === 'POST' && path === '/api/zbozi') {
        const nazev = String((await readJson(req)).nazev ?? '').trim().slice(0, 80);
        if (!nazev) throw fail('Chybí název zboží.');
        if (overview().some((z) => z.nazev.toLowerCase() === nazev.toLowerCase())) throw fail('Takové zboží už v seznamu je.');
        db.zbozi.push(nazev);
        await save();
        return send(200, { ok: true });
      }
      return send(404, { chyba: 'Nenalezeno.' });
    } catch (e) {
      if (!e.user) log('Sklad – chyba:', e.message);
      return send(e.user ? 400 : 500, { chyba: e.user ? e.message : 'Chyba při ukládání, zkus to znovu.' });
    }
  });
  await new Promise((ok, err) => { server.once('error', err); server.listen(port, ok); });
  log(`Sklad: stránka běží na portu ${port}, data v ${file} (${db.doklady.length} dokladů)`);

  return {
    summary,
    // Po každém stažení: seznam zboží v automatu a kolik kusů v něm chybí (jen pro informaci ve formuláři).
    async setMachineItems(items) {
      db.automat = items;
      db.automatStazeno = new Date().toISOString();
      await save();
    },
    close: () => server.close(),
  };
}
