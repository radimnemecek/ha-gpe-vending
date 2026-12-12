// Doplněk Home Assistant: pravidelně stáhne sklad a dnešní prodeje z GPE (A5Web)
// a publikuje je přes MQTT discovery jako zařízení s entitami.
import { readFile, writeFile } from 'node:fs/promises';
import mqtt from 'mqtt';

const OPTIONS_FILE = process.env.OPTIONS_FILE || '/data/options.json';
const STATE_FILE = process.env.STATE_FILE || '/data/state.json';
const BASE = 'gpe_vending';
const AVAIL = `${BASE}/bridge/availability`;
const BRIDGE_STATE = `${BASE}/bridge/state`;
const REFRESH_CMD = `${BASE}/bridge/refresh`;

const log = (...a) => console.log(new Date().toISOString(), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const opt = JSON.parse(await readFile(OPTIONS_FILE, 'utf8'));
if (!opt.username || !opt.password) {
  log('CHYBA: V konfiguraci doplňku není vyplněné uživatelské jméno / heslo. Doplň je a doplněk restartuj.');
  await sleep(60_000); // ať se doplněk nerestartuje ve smyčce příliš rychle
  process.exit(1);
}

// gpe.mjs / data.mjs čtou nastavení z prostředí – nastavit před importem.
process.env.GPE_URL = opt.url.endsWith('/') ? opt.url : opt.url + '/';
process.env.GPE_OUT ||= '/config/debug';
const { login } = await import('./gpe.mjs');
const { listMachines, getStock, getSalesMulti, getRefills, getCatalog } = await import('./data.mjs');
const { startSklad } = await import('./sklad.mjs');

const cfg = {
  url: process.env.GPE_URL,
  user: opt.username,
  pass: opt.password,
  attempts: opt.login_attempts ?? 4,
  headless: true,
};
const lowPct = opt.low_percent ?? 30;
const intervalMin = Math.max(5, opt.scan_interval ?? 15);
const discoveryPrefix = opt.discovery_prefix || 'homeassistant';
// Období prodejů: klíč v konfiguraci → popisek na webu, název senzoru, začátek období.
const startOfDay = (d = new Date()) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
const PERIODS = {
  dnes: { label: 'Dnes', name: 'Dnešní tržba', key: 'sales_revenue', start: () => startOfDay() },
  vcera: { label: 'Včera', name: 'Tržba včera', key: 'sales_revenue_vcera', start: () => { const d = startOfDay(); d.setDate(d.getDate() - 1); return d; } },
  tento_tyden: { label: 'Tento týden', name: 'Tržba tento týden', key: 'sales_revenue_tento_tyden', start: () => { const d = startOfDay(); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d; } },
  tento_mesic: { label: 'Tento měsíc', name: 'Tržba tento měsíc', key: 'sales_revenue_tento_mesic', start: () => { const d = startOfDay(); d.setDate(1); return d; } },
};
const periods = [
  (opt.sales_today ?? true) && 'dnes',
  opt.sales_yesterday && 'vcera',
  opt.sales_this_week && 'tento_tyden',
  opt.sales_this_month && 'tento_mesic',
].filter(Boolean);
const wantToday = periods.includes('dnes') || !!opt.item_sales_sensors;
// Ostatní období se stahují jen 1× denně (a po restartu / tlačítku „Stáhnout teď“).
const dailyCache = { day: null, data: {} };
let catalogDay = null; // katalog zboží se stahuje jednou denně (a při ručním „Načíst teď“)
const wantedIds = (opt.machine_ids || []).map(String).map((s) => s.trim()).filter(Boolean);

// ---------- pomocné ----------
const slug = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'x';

async function loadState() {
  try { return JSON.parse(await readFile(STATE_FILE, 'utf8')); } catch { return {}; }
}
const persisted = { discoveryTopics: [], salesItems: {}, ...(await loadState()) };
const saveState = () => writeFile(STATE_FILE, JSON.stringify(persisted)).catch((e) => log('Nelze uložit stav:', e.message));

function inActiveWindow(now = new Date()) {
  const { active_from: f, active_to: t } = opt;
  if (!f || !t || f === t) return true;
  const hm = now.getHours() * 60 + now.getMinutes();
  const p = (s) => { const [h, m] = s.split(':').map(Number); return h * 60 + m; };
  const [a, b] = [p(f), p(t)];
  return a < b ? hm >= a && hm < b : hm >= a || hm < b; // i přes půlnoc
}

// ---------- sklad mimo automat (ruční příjemky a výdejky, stránka v postranním panelu) ----------
const SKLAD_STATE = `${BASE}/sklad/state`;
let publishSklad = () => {};
const skladHooks = { refresh: null, status: () => ({ bezi: false, chyba: null }) }; // naplní se, až běží plánování
let sklad = null;
try {
  sklad = await startSklad({
    file: process.env.SKLAD_FILE || '/config/sklad.json',
    port: Number(process.env.SKLAD_PORT) || 8099,
    open: process.env.SKLAD_OPEN === '1',
    log, onChange: (s) => publishSklad(s), hooks: skladHooks, vatPayer: opt.vat_payer ?? true,
  });
} catch (e) { log('CHYBA: Stránku Sklad se nepodařilo spustit:', e.message); }

// ---------- MQTT ----------
async function mqttSettings() {
  if (opt.mqtt_host) {
    return { host: opt.mqtt_host, port: opt.mqtt_port || 1883, username: opt.mqtt_username, password: opt.mqtt_password, ssl: false };
  }
  if (!process.env.SUPERVISOR_TOKEN) throw new Error('Chybí mqtt_host a neběžím pod Supervisorem.');
  const r = await fetch('http://supervisor/services/mqtt', { headers: { Authorization: `Bearer ${process.env.SUPERVISOR_TOKEN}` } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.data?.host) {
    throw new Error('V Home Assistantu není dostupný MQTT broker. Nainstaluj doplněk „Mosquitto broker“ a integraci MQTT, nebo vyplň mqtt_host v konfiguraci.');
  }
  return j.data;
}

let ms;
for (;;) {
  try { ms = await mqttSettings(); break; } catch (e) { log('CHYBA:', e.message); await sleep(60_000); }
}
const client = mqtt.connect({
  host: ms.host, port: ms.port, protocol: ms.ssl ? 'mqtts' : 'mqtt',
  username: ms.username || undefined, password: ms.password || undefined,
  clientId: `gpe_vending_${Math.random().toString(16).slice(2, 8)}`,
  will: { topic: AVAIL, payload: 'offline', retain: true, qos: 1 },
  reconnectPeriod: 5000,
});
const pub = (topic, payload, retain = true) =>
  client.publishAsync(topic, typeof payload === 'string' ? payload : JSON.stringify(payload), { retain, qos: 1 });

let lastDiscovery = null; // funkce, která znovu pošle discovery (po restartu HA)
client.on('connect', async () => {
  log(`MQTT připojeno (${ms.host}:${ms.port})`);
  await client.subscribeAsync([REFRESH_CMD, `${discoveryPrefix}/status`]);
  await pub(AVAIL, 'online');
  await publishBridgeDiscovery();
  publishSklad = (s) => pub(SKLAD_STATE, s).catch((e) => log('Sklad – MQTT:', e.message));
  if (sklad) publishSklad(sklad.summary());
});
client.on('error', (e) => log('MQTT chyba:', e.message));
client.on('message', (topic, buf) => {
  const msg = buf.toString();
  if (topic === REFRESH_CMD) { log('Ruční obnovení (tlačítko)'); trigger(true); }
  if (topic === `${discoveryPrefix}/status` && msg === 'online') { publishBridgeDiscovery(); lastDiscovery?.(); }
});

// ---------- discovery ----------
const origin = { name: 'GPE Vending add-on', sw_version: process.env.BUILD_VERSION || 'dev' };
const bridgeDevice = { identifiers: ['gpe_vending_bridge'], name: 'GPE Vending', manufacturer: 'IMA', model: 'A5Web scraper', configuration_url: cfg.url };
const availability = [{ topic: AVAIL }];

const bridgeTopics = new Set();
async function publishBridgeDiscovery() {
  const ents = [
    ['button', 'refresh', { name: 'Stáhnout teď', command_topic: REFRESH_CMD, icon: 'mdi:refresh' }],
    ['sensor', 'last_update', { name: 'Poslední aktualizace', device_class: 'timestamp', entity_category: 'diagnostic', state_topic: BRIDGE_STATE, value_template: '{{ value_json.last_update }}' }],
    ['binary_sensor', 'problem', { name: 'Chyba stahování', device_class: 'problem', entity_category: 'diagnostic', state_topic: BRIDGE_STATE, value_template: "{{ 'ON' if value_json.error else 'OFF' }}", json_attributes_topic: BRIDGE_STATE, json_attributes_template: "{{ {'chyba': value_json.error, 'posledni_pokus': value_json.last_attempt} | tojson }}" }],
  ];
  if (sklad) ents.push(['sensor', 'sklad', { name: 'Sklad', unit_of_measurement: 'ks', state_class: 'measurement', icon: 'mdi:warehouse', state_topic: SKLAD_STATE, value_template: '{{ value_json.kusu }}', json_attributes_topic: SKLAD_STATE, json_attributes_template: "{{ {'polozky': value_json.polozky, 'doplnit': value_json.doplnit, 'hodnota': value_json.hodnota, 'hodnota_automat': value_json.hodnota_automat, 'hodnota_celkem': value_json.hodnota_celkem} | tojson }}" }]);
  if (sklad) ents.push(['sensor', 'nakup', { name: 'Nákupní seznam', state_class: 'measurement', icon: 'mdi:cart-arrow-down', state_topic: SKLAD_STATE, value_template: '{{ value_json.nakup_pocet }}', json_attributes_topic: SKLAD_STATE, json_attributes_template: "{{ {'polozky': value_json.nakup, 'cil_dni': value_json.cil_dni} | tojson }}" }]);
  for (const [comp, key, c] of ents) {
    const t = `${discoveryPrefix}/${comp}/gpe_vending_bridge/${key}/config`;
    bridgeTopics.add(t);
    await pub(t, { ...c, unique_id: `gpe_vending_bridge_${key}`, availability, device: bridgeDevice, origin });
  }
}

function machineEntities(m, st) {
  const node = `gpe_vending_${m.uid}`;
  const stateTopic = `${BASE}/${m.uid}/state`;
  const device = {
    identifiers: [node], name: m.name || `Automat ${m.acronym || m.uid}`, manufacturer: 'IMA', model: 'A5 / GPE terminál',
    serial_number: m.uid, via_device: 'gpe_vending_bridge', configuration_url: `${cfg.url}Machines/Overview/${m.id}?Panel=stock`,
  };
  const out = [];
  const add = (comp, key, c) => out.push({
    topic: `${discoveryPrefix}/${comp}/${node}/${key}/config`,
    payload: { state_topic: stateTopic, ...c, unique_id: `${node}_${key}`, availability, device, origin },
  });
  const attrs = (expr) => ({ json_attributes_topic: stateTopic, json_attributes_template: `{{ ${expr} | tojson }}` });

  add('sensor', 'fill', { name: 'Zaplnění', unit_of_measurement: '%', state_class: 'measurement', icon: 'mdi:gauge', value_template: '{{ value_json.fill_pct }}', ...attrs("{'kusu': value_json.stock_current, 'kapacita': value_json.stock_max}") });
  add('sensor', 'low_count', { name: 'Docházející položky', state_class: 'measurement', icon: 'mdi:package-variant-closed-remove', value_template: '{{ value_json.low_count }}', ...attrs("{'polozky': value_json.low_items, 'text': value_json.low_text, 'hranice_pct': value_json.low_pct}") });
  add('binary_sensor', 'low', { name: 'Dochází zboží', device_class: 'problem', value_template: "{{ 'ON' if value_json.low_count > 0 else 'OFF' }}", ...attrs("{'polozky': value_json.low_items, 'text': value_json.low_text}") });
  add('sensor', 'empty_count', { name: 'Vyprodané položky', state_class: 'measurement', icon: 'mdi:package-variant-remove', value_template: '{{ value_json.empty_count }}', ...attrs("{'polozky': value_json.empty_items}") });
  for (const p of periods) {
    const P = PERIODS[p];
    add('sensor', P.key, { name: P.name, device_class: 'monetary', unit_of_measurement: 'CZK', state_class: 'total', last_reset_value_template: `{{ value_json.periods.${p}.od }}`, suggested_display_precision: 0, value_template: `{{ value_json.periods.${p}.trzba }}`, ...attrs(`value_json.periods.${p}`) });
  }
  if (periods.includes('dnes')) {
    add('sensor', 'sales_count', { name: 'Dnešní prodeje', unit_of_measurement: 'ks', state_class: 'total', last_reset_value_template: '{{ value_json.day_start }}', icon: 'mdi:cart', value_template: '{{ value_json.sales_count }}', ...attrs("{'polozky': value_json.sales_items}") });
  }
  add('binary_sensor', 'connection', { name: 'Připojení', device_class: 'connectivity', entity_category: 'diagnostic', value_template: "{{ 'ON' if value_json.connected else 'OFF' }}" });
  add('sensor', 'status', { name: 'Stav', icon: 'mdi:state-machine', entity_category: 'diagnostic', value_template: '{{ value_json.status }}' });
  add('sensor', 'last_transaction', { name: 'Poslední transakce', device_class: 'timestamp', value_template: '{{ value_json.last_transaction }}' });

  if (opt.item_stock_sensors ?? true) {
    for (const [k, i] of Object.entries(st.items)) {
      add('sensor', `stock_${k}`, { name: `Sklad ${i.name}`, unit_of_measurement: '%', state_class: 'measurement', icon: 'mdi:package-variant', value_template: `{{ value_json['items']['${k}'].pct }}`, ...attrs(`value_json['items']['${k}']`) });
    }
  }
  if (opt.item_sales_sensors) {
    for (const [k, i] of Object.entries(st.sold)) {
      add('sensor', `sold_${k}`, { name: `Prodej dnes ${i.name}`, unit_of_measurement: 'ks', state_class: 'total', last_reset_value_template: '{{ value_json.day_start }}', icon: 'mdi:cart-outline', value_template: `{{ value_json.sold['${k}'].count }}`, ...attrs(`value_json.sold['${k}']`) });
    }
  }
  return out;
}

// ---------- sestavení stavu jednoho automatu ----------
function buildState(m, stock, salesByPeriod) {
  const dayStart = startOfDay();
  const forMachine = (s) => s?.machines.find((x) => x.machine.includes(`[${m.uid}]`) || x.machine.startsWith(m.acronym + ' ') || x.machine === m.acronym);
  const sales = salesByPeriod.dnes?.data;
  const periodState = {};
  for (const p of periods) {
    const e = salesByPeriod[p];
    const pm = forMachine(e?.data);
    periodState[p] = {
      trzba: pm?.revenue ?? 0, ks: pm?.count ?? 0,
      polozky: (pm?.items ?? []).filter((i) => i.count > 0 || i.revenue > 0).sort((a, b) => b.revenue - a.revenue).map((i) => ({ nazev: i.name, ks: i.count, trzba: i.revenue })),
      od: PERIODS[p].start().toISOString(), stazeno: e?.fetchedAt ?? null,
    };
  }
  const inMachine = stock.items.filter((i) => i.inMachine);
  const isLow = (i) => i.current === 0 || i.pct <= lowPct || (i.critical > 0 && i.critical < i.max && i.current <= i.critical);
  const low = inMachine.filter(isLow).sort((a, b) => a.pct - b.pct);
  const empty = inMachine.filter((i) => i.current === 0);

  const items = {};
  for (const i of inMachine) {
    items[slug(i.name)] = { name: i.name, pct: i.pct, stav: i.current, kapacita: i.max, chybi: i.missing, dochazi: isLow(i) };
  }

  // Prodeje: řádek zařízení vypadá jako „634960 [634960]“ – párovat podle UID / akronymu.
  const sm = forMachine(sales);
  const salesItems = (sm?.items ?? []).filter((i) => i.count > 0 || i.revenue > 0).sort((a, b) => b.revenue - a.revenue);

  // Senzory prodejů po položkách: jednou viděná položka zůstává (s nulou), aby entity nemizely.
  const known = new Set(persisted.salesItems[m.uid] ?? []);
  for (const i of sm?.items ?? []) known.add(i.name);
  persisted.salesItems[m.uid] = [...known].sort();
  const sold = {};
  for (const name of known) {
    const i = sm?.items.find((x) => x.name === name);
    sold[slug(name)] = { name, count: i?.count ?? 0, trzba: i?.revenue ?? 0 };
  }

  return {
    fill_pct: stock.totalPct, stock_current: stock.totalCurrent, stock_max: stock.totalMax,
    low_pct: lowPct, low_count: low.length,
    low_items: low.map((i) => ({ nazev: i.name, pct: i.pct, stav: i.current, kapacita: i.max, doplnit: i.missing })),
    low_text: low.map((i) => `${i.name} ${i.current}/${i.max}`).join(', '),
    empty_count: empty.length, empty_items: empty.map((i) => i.name),
    sales_count: sm?.count ?? 0, sales_revenue: sm?.revenue ?? 0,
    sales_items: salesItems.map((i) => ({ nazev: i.name, ks: i.count, trzba: i.revenue })),
    day_start: dayStart.toISOString(), periods: periodState,
    connected: /^připojen/i.test(m.connection), status: m.status || null, last_transaction: m.lastTransaction,
    items, sold,
  };
}

// ---------- jeden cyklus ----------
async function cycle(forced = false) {
  const started = new Date();
  log('Stahuji data…');
  const { browser, page } = await login(cfg);
  let machines, stocks = [], refills = null, catalog = null;
  const sales = {}; // klíč období → { data, fetchedAt }
  try {
    machines = await listMachines(page);
    if (wantedIds.length) machines = machines.filter((m) => wantedIds.includes(m.id) || wantedIds.includes(m.uid));
    if (!machines.length) throw new Error(`Nenalezen žádný automat${wantedIds.length ? ` (machine_ids: ${wantedIds.join(', ')})` : ''}.`);
    for (const m of machines) stocks.push(await getStock(page, m.id));
    // Co stáhnout: „dnes“ vždy, ostatní období jen 1× denně (nebo při vynucení).
    const today = startOfDay().toDateString();
    if (dailyCache.day !== today || forced) { dailyCache.day = today; dailyCache.data = {}; }
    const fresh = periods.filter((p) => p !== 'dnes' && !dailyCache.data[p]);
    const toFetch = [...fresh, ...(wantToday ? ['dnes'] : [])]; // „Dnes“ poslední – zůstane nastavené na webu
    if (toFetch.length) {
      const res = await getSalesMulti(page, toFetch.map((p) => PERIODS[p].label));
      const now = new Date().toISOString();
      for (const p of toFetch) {
        const entry = { data: res[PERIODS[p].label], fetchedAt: now };
        if (p === 'dnes') sales.dnes = entry; else dailyCache.data[p] = entry;
      }
      if (fresh.length) log(`Staženy prodeje za: ${fresh.map((p) => PERIODS[p].label).join(', ')} (1× denně)`);
    }
    Object.assign(sales, dailyCache.data);
    // Doplnění automatu pro párování s doklady skladu; když se nepovede, zbytek dat se i tak uloží.
    if (sklad) {
      try { refills = await getRefills(page, sklad.knownRefills()); }
      catch (e) { log('Doplnění z automatu se nepodařilo načíst:', e.message.split('\n')[0]); }
      if (catalogDay !== today || forced) {
        try { catalog = await getCatalog(page); catalogDay = today; log(`Katalog zboží: ${catalog.length} položek`); }
        catch (e) { log('Katalog zboží se nepodařilo načíst:', e.message.split('\n')[0]); }
      }
    }
  } finally {
    await browser.close().catch(() => {});
  }

  const states = machines.map((m, i) => ({ m, st: buildState(m, stocks[i], sales) }));
  if (sklad) {
    // Seznam zboží a kolik kusů v automatech chybí – jen pro informaci ve formuláři skladu.
    const inMachines = {};
    for (const { st } of states) for (const i of Object.values(st.items)) {
      const x = (inMachines[i.name] ??= { chybi: 0, stav: 0, kapacita: 0 });
      x.chybi += i.chybi; x.stav += i.stav; x.kapacita += i.kapacita;
    }
    // Prodeje po zboží (součet přes automaty) – sklad si z nich vede historii pro nákupní seznam a marže.
    const sumSales = (pick) => {
      let any = false; const o = {};
      for (const { st } of states) { const l = pick(st); if (!l) continue; any = true; for (const i of l) { const x = (o[i.nazev] ??= [0, 0]); x[0] += i.ks; x[1] += i.trzba; } }
      return any ? o : undefined;
    };
    const prodeje = {
      dnes: wantToday ? sumSales((st) => st.sales_items) : undefined,
      vcera: sumSales((st) => st.periods.vcera?.stazeno && st.periods.vcera.polozky),
      mesic: sumSales((st) => st.periods.tento_mesic?.stazeno && st.periods.tento_mesic.polozky),
    };
    if (refills?.length) log(`Sklad: nová doplnění automatu: ${sklad.addRefills(refills)}`);
    if (catalog?.length) sklad.setCatalog(catalog);
    await sklad.setMachineItems(inMachines, prodeje).catch((e) => log('Sklad – nelze uložit seznam zboží:', e.message));
  }
  const sendDiscovery = async () => {
    const topics = new Set(bridgeTopics);
    for (const { m, st } of states) {
      for (const e of machineEntities(m, st)) { topics.add(e.topic); await pub(e.topic, e.payload); }
    }
    return topics;
  };
  const topics = await sendDiscovery();
  lastDiscovery = sendDiscovery;
  // Uklidit entity, které už neexistují (zboží vyřazené z automatu, vypnuté volby).
  for (const t of persisted.discoveryTopics) if (!topics.has(t)) await pub(t, '');
  persisted.discoveryTopics = [...topics];
  await saveState();

  await sleep(500); // ať HA stihne entity vytvořit před prvním stavem
  for (const { m, st } of states) {
    await pub(`${BASE}/${m.uid}/state`, st);
    log(`Automat ${m.uid}: zaplnění ${st.fill_pct} %, dochází ${st.low_count}, dnes ${st.sales_count} ks / ${st.sales_revenue} Kč`);
  }
  await pub(BRIDGE_STATE, { last_update: new Date().toISOString(), last_attempt: started.toISOString(), error: null });
}

// ---------- plánování ----------
let running = false, pending = false, timer = null, lastError = null;
skladHooks.status = () => ({ bezi: running, chyba: lastError });
skladHooks.refresh = () => { trigger(true); };
async function trigger(forced = false) {
  if (running) { pending = true; return; }
  if (!forced && !inActiveWindow()) {
    log(`Mimo aktivní dobu (${opt.active_from}–${opt.active_to}), přeskakuji.`);
    return schedule(intervalMin);
  }
  running = true;
  clearTimeout(timer);
  let ok = true;
  try {
    await cycle(forced);
    lastError = null;
  } catch (e) {
    ok = false;
    const msg = String(e.message || e).split('\n')[0];
    log('CHYBA cyklu:', msg);
    lastError = msg;
    await pub(BRIDGE_STATE, { last_update: null, last_attempt: new Date().toISOString(), error: msg }).catch(() => {});
  }
  running = false;
  if (pending) { pending = false; return trigger(true); }
  schedule(ok ? intervalMin : Math.min(intervalMin, 10)); // po chybě zkusit dřív
}
function schedule(min) {
  clearTimeout(timer);
  timer = setTimeout(() => trigger(false), min * 60_000);
  log(`Další stahování za ${min} min.`);
}

for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, async () => {
    log('Ukončuji…');
    await pub(AVAIL, 'offline').catch(() => {});
    client.end(false, () => process.exit(0));
    setTimeout(() => process.exit(0), 3000);
  });
}

log(`GPE Vending: interval ${intervalMin} min, hranice „dochází“ ${lowPct} %, automaty: ${wantedIds.length ? wantedIds.join(', ') : 'všechny'}, prodeje: ${periods.join(', ') || 'žádné'}`);
await new Promise((r) => client.once('connect', r));
await sleep(1000);
trigger(true);
