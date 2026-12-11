// Sklad mimo automat: ručně vedené příjemky, výdejky a inventury (jen zboží + počet kusů).
// Stránka se zobrazuje v Home Assistantu přes ingress (postranní panel).
import { createServer } from 'node:http';
import { readFile, writeFile, rename } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { xlsx } from './xlsx.mjs';

const TYPES = { prijem: 'P', vydej: 'V', inventura: 'I' };
const INGRESS_IP = '172.30.32.2'; // odtud chodí požadavky z Home Assistantu

const DUVODY = { automat: 'Do automatu', odpis: 'Odpis', vratka: 'Vratka dodavateli', jine: 'Jiné' };
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export async function startSklad({ file, port, open = false, log = console.log, onChange = () => {}, hooks = {}, vatPayer = true }) {
  let db = { doklady: [], zbozi: [], automat: {}, cisla: {}, prodeje: {}, mesic: null, nastaveni: { cilDni: 14 }, nakup: {}, doplneni: [], katalog: [] };
  try { db = { ...db, ...JSON.parse(await readFile(file, 'utf8')) }; db.nastaveni = { cilDni: 14, ...db.nastaveni }; } catch (e) {
    if (e.code !== 'ENOENT') throw new Error(`Soubor skladu ${file} nejde přečíst (${e.message}). Neměním ho – oprav ho nebo obnov ze zálohy.`);
  }
  // Nákupní seznam je výslovný seznam „zboží → kolik koupit“; nuly ze staršího zápisu („nekupovat“) do něj nepatří.
  for (const [k, v] of Object.entries(db.nakup)) if (!(v > 0)) delete db.nakup[k];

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

  // Doplnění automatu stažená z portálu. Vyřízené je to, které má platný doklad, nebo je označené „nepárovat“.
  const liveDoc = (id) => db.doklady.some((d) => d.id === id && !d.storno);
  const refillDocs = (r) => (r.doklady ?? []).filter(liveDoc);
  const refillOpen = (r) => !r.ignor && !refillDocs(r).length;
  const refillKey = (r) => `${r.cas}|${r.zarizeni}|${r.davka}`;
  const refillSig = (r) => r.polozky.map((p) => `${p.nazev}:${p.doplneno}:${p.odebrano}`).sort().join(',');
  function knownRefills() {
    const k = {};
    for (const r of db.doplneni) k[refillKey(r)] = (k[refillKey(r)] ?? 0) + 1;
    return k;
  }
  function addRefills(list) {
    let added = 0;
    const have = new Set(db.doplneni.map((r) => r.id));
    for (const r of list) {
      // Dva záznamy ve stejné minutě a dávce se liší obsahem; úplně stejné dostanou pořadové číslo.
      let n = 1, id;
      const batch = list.filter((x) => refillKey(x) === refillKey(r) && refillSig(x) === refillSig(r));
      n = batch.indexOf(r) + 1;
      id = `${refillKey(r)}|${refillSig(r)}${n > 1 ? `#${n}` : ''}`;
      if (have.has(id)) continue;
      have.add(id);
      db.doplneni.push({ id, cas: r.cas, zarizeni: r.zarizeni, davka: r.davka, polozky: r.polozky, doklady: [], ignor: !r.polozky.length });
      added++;
    }
    db.doplneni.sort((a, b) => (a.cas < b.cas ? 1 : a.cas > b.cas ? -1 : 0));
    // Držet jen rozumnou historii: všechna nevyřízená a posledních 300 vyřízených.
    let done = 0;
    db.doplneni = db.doplneni.filter((r) => refillOpen(r) || ++done <= 300);
    return added;
  }

  // Průměrná nákupní cena bez DPH: vážený průměr jen z řádků příjemek, kde je cena vyplněná.
  function avgPrices() {
    const a = {};
    for (const d of db.doklady) {
      if (d.storno || d.typ !== 'prijem') continue;
      for (const p of d.polozky) {
        if (p.cena == null) continue;
        const x = (a[p.nazev] ??= { ks: 0, suma: 0, sumaS: 0, posledni: null, dph: null });
        x.ks += p.ks; x.suma += p.ks * p.cena; x.sumaS += p.ks * p.cena * (1 + (p.dph ?? 0) / 100); x.posledni = p.cena; x.dph = p.dph ?? null;
      }
    }
    return a;
  }
  const round2 = (n) => Math.round(n * 100) / 100;

  // Rychlost prodeje (ks/den) a poslední prodejní cena z uložené historie prodejů automatu.
  function salesStats() {
    const today = new Date();
    const tKey = ymd(today);
    const from = new Date(today); from.setDate(from.getDate() - 14);
    const days = Object.keys(db.prodeje).filter((d) => d >= ymd(from) && d < tKey).sort();
    const sum = (keys) => { const o = {}; for (const k of keys) for (const [n, [ks]] of Object.entries(db.prodeje[k] ?? {})) o[n] = (o[n] ?? 0) + ks; return o; };
    let ks = {}, dni = 0, zaklad = 'zatím nejsou žádné prodeje';
    const span = days.length ? Math.round((new Date(tKey) - new Date(days[0])) / 864e5) : 0;
    const m = db.mesic && db.mesic.od === tKey.slice(0, 8) + '01' ? db.mesic : null;
    if (span >= 7) { ks = sum(days); dni = span; zaklad = `prodeje za posledních ${span} dní`; }
    else if (m && today.getDate() >= 3) { for (const [n, [k]] of Object.entries(m.polozky)) ks[n] = k; dni = today.getDate(); zaklad = `prodeje za tento měsíc (${dni} dní)`; }
    else if (span >= 1) { ks = sum(days); dni = span; zaklad = `prodeje za ${span === 1 ? 'poslední den' : `poslední ${span} dny`} – odhad se zpřesní`; }
    else if (db.prodeje[tKey]) { ks = sum([tKey]); dni = 1; zaklad = 'jen dnešní prodeje – odhad se zpřesní'; }
    // Prodejní cena: nejnovější den, kdy se zboží prodalo.
    const cena = {};
    const sources = [...Object.keys(db.prodeje).sort().reverse().map((k) => db.prodeje[k]), m?.polozky ?? {}];
    for (const src of sources) for (const [n, [k, t]] of Object.entries(src)) if (!(n in cena) && k > 0 && t > 0) cena[n] = round2(t / k);
    return { ks, dni, zaklad, cena };
  }

  function overview() {
    const s = stock();
    const avg = avgPrices();
    const st = salesStats();
    const cil = db.nastaveni.cilDni;
    const names = new Set([...db.katalog, ...Object.keys(db.automat), ...db.zbozi, ...Object.keys(s), ...db.doplneni.filter(refillOpen).flatMap((r) => r.polozky.map((p) => p.nazev))]);
    return [...names].sort((a, b) => a.localeCompare(b, 'cs')).map((nazev) => {
      const sklad = s[nazev] ?? 0;
      const a = db.automat[nazev];
      const prumCena = avg[nazev]?.ks ? round2(avg[nazev].suma / avg[nazev].ks) : null;
      const dph = avg[nazev]?.dph ?? null;
      // Náklad na kus: plátce DPH počítá bez DPH, neplátce s DPH (DPH si nemůže odečíst).
      const prumCenaSDph = avg[nazev]?.ks ? round2(avg[nazev].sumaS / avg[nazev].ks) : null;
      const naklad = vatPayer ? prumCena : prumCenaSDph;
      const prodejDen = st.dni ? (st.ks[nazev] ?? 0) / st.dni : null;
      const zasoba = Math.max(sklad, 0) + (a?.stav ?? 0);
      const doporuceno = prodejDen > 0 ? Math.max(0, Math.ceil(prodejDen * cil - zasoba)) : 0;
      // Marže: plátce DPH porovnává ceny bez DPH (prodejní cena z automatu je s DPH), neplátce ceny s DPH.
      const prodejni = st.cena[nazev] ?? null;
      let marzeKc = null, marzePct = null;
      if (prodejni != null && prumCena != null && (dph != null || !vatPayer)) {
        const prodej = vatPayer ? prodejni / (1 + dph / 100) : prodejni;
        const nakup = naklad;
        marzeKc = round2(prodej - nakup); marzePct = prodej > 0 ? Math.round(((prodej - nakup) / prodej) * 1000) / 10 : null;
      }
      return {
        nazev, sklad,
        vAutomatu: !!a, chybi: a?.chybi ?? null, stavAutomat: a?.stav ?? null,
        prumCena, prumCenaSDph, naklad, posledniCena: avg[nazev]?.posledni ?? null, posledniDph: dph,
        prodejniCena: prodejni, marzeKc, marzePct,
        prodejDen: prodejDen == null ? null : Math.round(prodejDen * 100) / 100,
        vystaciDni: prodejDen > 0 ? Math.round((zasoba / prodejDen) * 10) / 10 : null,
        // doporuceno = výpočet podle prodejů; koupit = počet na nákupním seznamu (0 = na seznamu není).
        doporuceno, koupit: db.nakup[nazev] ?? 0,
      };
    });
  }
  const machineValue = (z) => round2(z.reduce((a, i) => a + (i.naklad != null ? (i.stavAutomat ?? 0) * i.naklad : 0), 0));
  const stockValue = (z) => round2(z.reduce((a, i) => a + (i.naklad != null ? Math.max(i.sklad, 0) * i.naklad : 0), 0));

  const summary = () => {
    const z = overview();
    const nakup = z.filter((i) => i.koupit > 0).sort((a, b) => (a.vystaciDni ?? 1e9) - (b.vystaciDni ?? 1e9));
    return {
      kusu: z.reduce((a, i) => a + i.sklad, 0), hodnota: stockValue(z), hodnota_automat: machineValue(z), hodnota_celkem: round2(stockValue(z) + machineValue(z)),
      polozky: z.filter((i) => i.sklad !== 0).map((i) => ({ nazev: i.nazev, ks: i.sklad, prumerna_cena: i.naklad })),
      doplnit: z.filter((i) => i.chybi > 0).sort((a, b) => b.chybi - a.chybi).map((i) => ({ nazev: i.nazev, chybi: i.chybi, sklad: i.sklad })),
      nakup_pocet: nakup.length, nesparovana_doplneni: db.doplneni.filter(refillOpen).length, cil_dni: db.nastaveni.cilDni,
      nakup: nakup.map((i) => ({ nazev: i.nazev, koupit: i.koupit, doporuceno: i.doporuceno, sklad: i.sklad, v_automatu: i.stavAutomat, vystaci_dni: i.vystaciDni })),
    };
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
      // V příjemce může být stejné zboží na více řádcích (např. dvě příchutě za různou cenu).
      if (seen.has(nazev) && typ !== 'prijem') throw fail(`Zboží „${nazev}“ je v dokladu dvakrát.`);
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

    // Doplnění z automatu, která tento doklad vyřizuje.
    const refs = [...new Set(Array.isArray(body.doplneni) ? body.doplneni.map(String) : [])];
    const refills = refs.map((id) => db.doplneni.find((r) => r.id === id));
    if (refills.some((r) => !r)) throw fail('Některé vybrané doplnění už v seznamu není. Načti stránku znovu.');
    if (refs.length && typ === 'inventura') throw fail('Doplnění z automatu nejde spárovat s inventurou.');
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
      ...(typ === 'vydej' ? { duvod: DUVODY[body.duvod] ? body.duvod : 'automat' } : {}),
      vytvoreno: new Date().toISOString(), storno: null,
    };
    // Naskladněné zboží už je koupené – vlastní počet k nákupu se u něj zruší a znovu platí výpočet.
    if (typ === 'prijem') for (const p of polozky) delete db.nakup[p.nazev];
    if (replaced) {
      replaced.storno = doc.vytvoreno; replaced.nahrazen = doc.id; doc.nahrazuje = replaced.id;
      // Oprava dokladu: spárovaná doplnění přejdou na nový doklad.
      for (const r of db.doplneni) if (r.doklady?.includes(replaced.id) && !refills.includes(r)) refills.push(r);
    }
    for (const r of refills) { r.doklady = [...new Set([...(r.doklady ?? []), doc.id])]; r.ignor = false; }
    if (refills.length) doc.doplneni = refills.length;
    db.doklady.push(doc);
    return doc;
  }

  function csv() {
    const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const cz = (n) => (n == null ? '' : String(round2(n)).replace('.', ','));
    const rows = [['Doklad', 'Typ', 'Důvod výdeje', 'Datum', 'Dodavatel', 'Zboží', 'Kusů', 'Cena za kus bez DPH', 'DPH %', 'Celkem bez DPH', 'Celkem s DPH', 'Poznámka', 'Stornováno'].map(q).join(';')];
    const label = { prijem: 'Příjemka', vydej: 'Výdejka', inventura: 'Inventura' };
    for (const d of db.doklady) {
      for (const p of d.polozky) {
        const ks = d.typ === 'vydej' ? -p.ks : p.ks;
        const bez = p.cena == null ? null : p.ks * p.cena;
        const s = bez == null || p.dph == null ? null : bez * (1 + p.dph / 100);
        rows.push([d.id, label[d.typ], d.typ === 'vydej' ? DUVODY[d.duvod ?? 'automat'] : '', d.datum, d.dodavatel, p.nazev, ks, cz(p.cena), cz(p.dph), cz(bez), cz(s), d.poznamka, d.storno ? 'ano' : ''].map(q).join(';'));
      }
    }
    return '﻿' + rows.join('\r\n') + '\r\n';
  }

  // ---------- exporty do Excelu (připravené k tisku na šířku stránky) ----------
  const LABEL = { prijem: 'Příjemka', vydej: 'Výdejka', inventura: 'Inventura' };
  const czDate = (s) => { const [y, m, d] = s.slice(0, 10).split('-'); return `${+d}. ${+m}. ${y}`; };
  const plain = (s) => String(s).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const cenaLabel = vatPayer ? 'bez DPH' : 's DPH';
  const lineTotals = (p) => { const bez = p.cena == null ? null : p.ks * p.cena; return [bez, bez == null || p.dph == null ? null : bez * (1 + p.dph / 100)]; };

  function exportSklad() {
    const z = overview().filter((i) => i.sklad !== 0 || i.vAutomatu);
    const rows = z.map((i) => [i.nazev, i.sklad, i.stavAutomat, i.naklad, i.naklad != null ? round2(Math.max(i.sklad, 0) * i.naklad) : null, i.prodejniCena, i.marzeKc, i.marzePct]);
    return xlsx({ sheet: 'Sklad', title: `Stav skladu k ${czDate(ymd(new Date()))}`, info: [`Ceny a hodnota ${cenaLabel}, podle průměrných nákupních cen.`], landscape: true,
      columns: [{ name: 'Zboží', width: 30 }, { name: 'Skladem ks', width: 11, type: 'int' }, { name: 'V automatu ks', width: 12, type: 'int' }, { name: `Nákupní cena ${cenaLabel}`, width: 14, type: 'money' },
        { name: 'Hodnota skladu', width: 14, type: 'money' }, { name: 'Prodejní cena', width: 13, type: 'money' }, { name: 'Marže Kč', width: 11, type: 'money' }, { name: 'Marže %', width: 10, type: 'money' }],
      rows, total: ['Celkem', z.reduce((a, i) => a + i.sklad, 0), z.reduce((a, i) => a + (i.stavAutomat ?? 0), 0), null, stockValue(z), null, null, null] });
  }
  function exportNakup() {
    const z = overview().filter((i) => i.koupit > 0).sort((a, b) => (a.vystaciDni ?? 1e9) - (b.vystaciDni ?? 1e9));
    return xlsx({ sheet: 'Nákup', title: `Nákupní seznam ${czDate(ymd(new Date()))}`, info: ['Poslední sloupec je na odškrtávání.'],
      columns: [{ name: 'Zboží', width: 32 }, { name: 'Koupit ks', width: 11, type: 'int' }, { name: 'Skladem ks', width: 11, type: 'int' }, { name: 'V automatu ks', width: 12, type: 'int' }, { name: 'Vystačí dní', width: 11, type: 'money' }, { name: 'Koupeno', width: 12 }],
      rows: z.map((i) => [i.nazev, i.koupit, i.sklad, i.stavAutomat, i.vystaciDni, null]), total: ['Celkem', z.reduce((a, i) => a + i.koupit, 0), null, null, null, null] });
  }
  function exportDoklady(q) {
    const typ = q.get('typ') || '', mesic = q.get('mesic') || '', zb = plain((q.get('zbozi') || '').trim());
    const docs = [...db.doklady].reverse().filter((d) => (!typ || d.typ === typ) && (!mesic || d.datum.startsWith(mesic)) && (!zb || d.polozky.some((p) => plain(p.nazev).includes(zb))));
    const rows = [];
    for (const d of docs) for (const p of d.polozky) {
      if (zb && !plain(p.nazev).includes(zb)) continue;
      const [bez, s] = lineTotals(p);
      rows.push([d.id, LABEL[d.typ] + (d.typ === 'vydej' ? ` – ${DUVODY[d.duvod ?? 'automat']}` : ''), czDate(d.datum), d.dodavatel ?? '', p.nazev, d.typ === 'vydej' ? -p.ks : p.ks, p.cena ?? null, p.dph ?? null, bez, s, d.poznamka ?? '', d.storno ? 'ano' : '']);
    }
    const filtr = [typ && LABEL[typ], mesic && `${+mesic.slice(5)}/${mesic.slice(0, 4)}`, zb && `zboží „${q.get('zbozi').trim()}“`].filter(Boolean);
    return xlsx({ sheet: 'Doklady', title: 'Doklady skladu', info: [filtr.length ? `Filtr: ${filtr.join(', ')}` : 'Všechny doklady', `Vytištěno ${czDate(ymd(new Date()))}`], landscape: true,
      columns: [{ name: 'Doklad', width: 13 }, { name: 'Typ', width: 20 }, { name: 'Datum', width: 11 }, { name: 'Dodavatel', width: 16 }, { name: 'Zboží', width: 26 }, { name: 'Kusů', width: 8, type: 'int' },
        { name: 'Cena/ks bez DPH', width: 11, type: 'money' }, { name: 'DPH %', width: 7, type: 'int' }, { name: 'Celkem bez DPH', width: 12, type: 'money' }, { name: 'Celkem s DPH', width: 12, type: 'money' }, { name: 'Poznámka', width: 26 }, { name: 'Storno', width: 8 }],
      rows });
  }
  function exportDoklad(id) {
    const d = db.doklady.find((x) => x.id === id);
    if (!d) throw fail('Doklad neexistuje.');
    const info = [`Datum: ${czDate(d.datum)}`];
    if (d.dodavatel) info.push(`Dodavatel: ${d.dodavatel}`);
    if (d.typ === 'vydej') info.push(`Důvod: ${DUVODY[d.duvod ?? 'automat']}`);
    if (d.poznamka) info.push(`Poznámka: ${d.poznamka}`);
    if (d.storno) info.push(d.nahrazen ? `Nahrazeno dokladem ${d.nahrazen}` : 'STORNOVÁNO');
    const inv = d.typ === 'inventura', priced = d.polozky.some((p) => p.cena != null);
    const columns = inv ? [{ name: 'Zboží', width: 34 }, { name: 'Vedeno ks', width: 12, type: 'int' }, { name: 'Skutečnost ks', width: 13, type: 'int' }, { name: 'Rozdíl ks', width: 12, type: 'int' }]
      : priced ? [{ name: 'Zboží', width: 34 }, { name: 'Kusů', width: 9, type: 'int' }, { name: 'Cena/ks bez DPH', width: 12, type: 'money' }, { name: 'DPH %', width: 8, type: 'int' }, { name: 'Celkem bez DPH', width: 14, type: 'money' }, { name: 'Celkem s DPH', width: 14, type: 'money' }]
      : [{ name: 'Zboží', width: 40 }, { name: 'Kusů', width: 12, type: 'int' }];
    const rows = d.polozky.map((p) => inv ? [p.nazev, p.puvodne, p.skutecnost, p.ks] : priced ? [p.nazev, p.ks, p.cena ?? null, p.dph ?? null, ...lineTotals(p)] : [p.nazev, p.ks]);
    const sum = (f) => round2(d.polozky.reduce((a, p) => a + (f(p) ?? 0), 0));
    const total = inv ? ['Celkem', null, null, sum((p) => p.ks)] : priced ? ['Celkem', sum((p) => p.ks), null, null, sum((p) => lineTotals(p)[0]), sum((p) => lineTotals(p)[1])] : ['Celkem', sum((p) => p.ks)];
    return xlsx({ sheet: d.id, title: `${LABEL[d.typ]} ${d.id}`, info, columns, rows, total });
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
        const zbozi = overview();
        const st = salesStats();
        let done = 0;
        const doplneni = db.doplneni.filter((r) => refillOpen(r) || ++done <= 30).map((r) => ({ id: r.id, cas: r.cas, zarizeni: r.zarizeni, davka: r.davka, polozky: r.polozky, ignor: !!r.ignor, doklady: refillDocs(r), otevrene: refillOpen(r) }));
        return send(200, { zbozi, doplneni, doklady: [...db.doklady].reverse(), dodavatele, automatStazeno: db.automatStazeno ?? null,
          hodnotaSkladu: stockValue(zbozi), hodnotaAutomat: machineValue(zbozi), cilDni: db.nastaveni.cilDni, zakladProdeju: st.zaklad, platceDph: vatPayer, duvody: DUVODY, stahovani: hooks.status?.() ?? { bezi: false, chyba: null } });
      }
      if (req.method === 'GET' && path.startsWith('/export/') && path.endsWith('.xlsx')) {
        const q = new URL(req.url, 'http://x').searchParams;
        const kind = path.slice(8, -5);
        const made = kind === 'sklad' ? [exportSklad(), `sklad-${ymd(new Date())}`] : kind === 'nakup' ? [exportNakup(), `nakupni-seznam-${ymd(new Date())}`]
          : kind === 'doklady' ? [exportDoklady(q), 'sklad-doklady'] : kind === 'doklad' ? [exportDoklad(q.get('id') || ''), (q.get('id') || 'doklad').replace(/[^A-Za-z0-9-]/g, '')] : null;
        if (!made) return send(404, { chyba: 'Nenalezeno.' });
        res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename="${made[1]}.xlsx"` });
        return res.end(made[0]);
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
      if (req.method === 'POST' && path === '/api/doplneni') {
        const b = await readJson(req);
        const ids = new Set(Array.isArray(b.ids) ? b.ids.map(String) : []);
        const hit = db.doplneni.filter((r) => ids.has(r.id));
        if (!hit.length) throw fail('Není vybrané žádné doplnění.');
        for (const r of hit) r.ignor = !!b.ignor;
        await save(); onChange(summary());
        log(`Sklad: doplnění ${b.ignor ? 'označena jako nepárovat' : 'vrácena k párování'}: ${hit.length}`);
        return send(200, { ok: true });
      }
      if (req.method === 'POST' && path === '/api/obnovit') {
        await readJson(req);
        if (!hooks.refresh) throw fail('Doplněk se ještě spouští, zkus to za chvíli.');
        hooks.refresh();
        log('Sklad: ruční načtení zboží z automatu');
        return send(200, { ok: true });
      }
      if (req.method === 'POST' && path === '/api/nastaveni') {
        const n = Number((await readJson(req)).cilDni);
        if (!Number.isInteger(n) || n < 1 || n > 180) throw fail('Počet dní musí být celé číslo od 1 do 180.');
        db.nastaveni.cilDni = n;
        await save(); onChange(summary());
        return send(200, { ok: true });
      }
      if (req.method === 'POST' && path === '/api/nakup') {
        const b = await readJson(req);
        if (b.vse) db.nakup = {};
        else if (b.navrhnout) {
          // Návrh podle prodejů na zadaný počet dní nahradí celý seznam.
          if (b.cilDni != null) {
            const n = Number(b.cilDni);
            if (!Number.isInteger(n) || n < 1 || n > 180) throw fail('Počet dní musí být celé číslo od 1 do 180.');
            db.nastaveni.cilDni = n;
          }
          db.nakup = {};
          for (const z of overview()) if (z.doporuceno > 0) db.nakup[z.nazev] = z.doporuceno;
        } else {
          const nazev = String(b.nazev ?? '').trim();
          if (!nazev) throw fail('Chybí název zboží.');
          if (b.ks == null || b.ks === '' || Number(b.ks) === 0) delete db.nakup[nazev];
          else {
            const n = Number(b.ks);
            if (!Number.isInteger(n) || n < 0 || n > 100000) throw fail('Počet kusů musí být celé číslo.');
            db.nakup[nazev] = n;
          }
        }
        await save(); onChange(summary());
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
    summary, knownRefills, addRefills,
    // Po každém stažení: seznam zboží v automatu a kolik kusů v něm chybí (jen pro informaci ve formuláři).
    // prodeje: { dnes: {nazev: [ks, tržba]}, vcera?: {...}, mesic?: {...} } – ukládá se historie po dnech pro nákupní seznam.
    // Celý katalog zboží z portálu: sklad pak nabízí i zboží, které právě není v žádné spirále. Uloží se s nejbližším setMachineItems.
    setCatalog(list) { db.katalog = [...new Set(list.map((n) => String(n).trim()).filter(Boolean))]; },
    async setMachineItems(items, prodeje = {}) {
      db.automat = items;
      db.automatStazeno = new Date().toISOString();
      const now = new Date();
      if (prodeje.dnes) db.prodeje[ymd(now)] = prodeje.dnes;
      if (prodeje.vcera) { const y = new Date(now); y.setDate(y.getDate() - 1); db.prodeje[ymd(y)] = prodeje.vcera; }
      if (prodeje.mesic) db.mesic = { od: ymd(now).slice(0, 8) + '01', polozky: prodeje.mesic };
      const limit = new Date(now); limit.setDate(limit.getDate() - 120);
      for (const k of Object.keys(db.prodeje)) if (k < ymd(limit)) delete db.prodeje[k];
      await save(); onChange(summary());
    },
    close: () => server.close(),
  };
}
