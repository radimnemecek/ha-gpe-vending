// Sdílená logika: přihlášení do GPE (A5Web, Blazor Server + MudBlazor) s opakováním.
// Každý pokus běží v ÚPLNĚ NOVÉM prohlížeči (žádná cache, cookies ani localStorage),
// což odpovídá "vyčistit cache a otevřít formulář nanovo".
import { chromium } from 'playwright-core';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';

// Kam se ukládají screenshoty neúspěšných přihlášení a výstupy (GPE_OUT, jinak ./out).
export const OUT = resolve(process.env.GPE_OUT || 'out') + sep;

export function config() {
  const url = process.env.GPE_URL || 'https://gpe.vending.ima.cz/';
  const user = process.env.GPE_USER;
  const pass = process.env.GPE_PASS;
  const attempts = Number(process.env.GPE_LOGIN_ATTEMPTS || 4);
  const headless = process.env.HEADLESS !== '0';
  if (!user || !pass) {
    throw new Error('Chybí GPE_USER / GPE_PASS v souboru .env (viz .env.example).');
  }
  return { url, user, pass, attempts, headless };
}

const log = (...a) => console.log(new Date().toISOString(), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function blazorCrashed(page) {
  return page
    .locator('#blazor-error-ui')
    .evaluate((el) => getComputedStyle(el).display !== 'none')
    .catch(() => false);
}

async function tryLogin(page, { url, user, pass }) {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 });

  const userInput = page.locator('form input[type="text"]').first();
  const passInput = page.locator('form input[type="password"]').first();
  const submit = page.locator('form button[type="submit"]').first();

  await passInput.waitFor({ state: 'visible', timeout: 20_000 });
  // Počkat, až se Blazor připojí přes websocket – jinak formulář na klik nereaguje.
  await page.waitForFunction(() => !!window.Blazor, null, { timeout: 15_000 });
  await sleep(1000);

  // MudBlazor bere hodnotu až při change/blur, proto psát "jako člověk" a odTabovat.
  await userInput.click();
  await userInput.fill('');
  await userInput.pressSequentially(user, { delay: 20 });
  await userInput.press('Tab');
  await passInput.click();
  await passInput.fill('');
  await passInput.pressSequentially(pass, { delay: 20 });
  await passInput.press('Tab');
  await sleep(300);
  await submit.click();

  // Úspěch = opustíme /Account/Login. Neúspěch = hláška, pád Blazoru nebo timeout.
  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline) {
    if (!/\/Account\/Login/i.test(page.url())) {
      await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
      if (!/\/Account\/Login/i.test(page.url())) return { ok: true };
    }
    if (await blazorCrashed(page)) return { ok: false, reason: 'Blazor error UI (spadlé spojení)' };
    const msg = await page
      .locator('.mud-alert-message, .mud-snackbar-content-message, .validation-message, .mud-input-helper-text.mud-input-error')
      .allInnerTexts()
      .catch(() => []);
    const text = msg.map((s) => s.trim()).filter(Boolean).join(' | ');
    if (text) return { ok: false, reason: `Hláška: ${text}` };
    await sleep(500);
  }
  return { ok: false, reason: 'Timeout – stránka zůstala na loginu' };
}

/**
 * Přihlásí se (s opakováním) a vrátí { browser, context, page }.
 * Volající je zodpovědný za browser.close().
 */
export async function login(cfg = config()) {
  await mkdir(OUT, { recursive: true });
  let lastReason = '';
  let fatal = null;
  for (let i = 1; i <= cfg.attempts; i++) {
    log(`Pokus o přihlášení ${i}/${cfg.attempts} (čistý prohlížeč)…`);
    const browser = await chromium.launch({
      headless: cfg.headless,
      // V kontejneru (doplněk HA) se použije systémové Chromium a běží se jako root.
      executablePath: process.env.CHROMIUM_PATH || undefined,
      args: process.env.CHROMIUM_PATH ? ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'] : [],
    });
    const context = await browser.newContext({ locale: 'cs-CZ', viewport: { width: 1400, height: 900 } });
    const page = await context.newPage();
    try {
      const res = await tryLogin(page, cfg);
      if (res.ok) {
        log(`Přihlášeno ✔  (${page.url()})`);
        return { browser, context, page };
      }
      lastReason = res.reason;
      log(`Nepovedlo se: ${res.reason}`);
      if (/neplatn|invalid|incorrect/i.test(res.reason)) {
        // Špatné údaje – opakování nepomůže a mohlo by zamknout účet.
        await page.screenshot({ path: `${OUT}login-fail-${i}.png`, fullPage: true }).catch(() => {});
        await browser.close();
        fatal = `Server odmítl přihlašovací údaje (${res.reason}). Zkontroluj .env.`;
        break;
      }
    } catch (e) {
      lastReason = e.message.split('\n')[0];
      log(`Chyba: ${lastReason}`);
    }
    await page.screenshot({ path: `${OUT}login-fail-${i}.png`, fullPage: true }).catch(() => {});
    await browser.close();
    await sleep(2000 * i); // mírný backoff
  }
  if (fatal) throw new Error(fatal);
  throw new Error(`Přihlášení selhalo po ${cfg.attempts} pokusech. Poslední důvod: ${lastReason}`);
}

export async function dumpPage(page, name) {
  await mkdir(OUT, { recursive: true });
  await page.screenshot({ path: `${OUT}${name}.png`, fullPage: true });
  await writeFile(`${OUT}${name}.html`, await page.content());
  await writeFile(`${OUT}${name}.txt`, await page.locator('body').innerText());
}
