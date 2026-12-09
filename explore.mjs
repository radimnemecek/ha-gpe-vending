// Průzkum: otevře zadané stránky a uloží screenshot, HTML, text + seznam tlačítek a tabulek.
// Použití: node --env-file=.env explore.mjs <cesta> [<cesta>…]
import { writeFile } from 'node:fs/promises';
import { login, dumpPage, OUT } from './gpe_vending/app/gpe.mjs';

const paths = process.argv.slice(2);
const { browser, page } = await login();
try {
  for (const p of paths) {
    const name = 'explore-' + p.replace(/[^a-z0-9]+/gi, '_').replace(/^_|_$/g, '');
    await page.goto(new URL(p, process.env.GPE_URL).href, { waitUntil: 'domcontentloaded' });
    await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => {});
    await page.waitForTimeout(3000);
    await dumpPage(page, name);
    const info = await page.evaluate(() => ({
      url: location.href,
      buttons: [...document.querySelectorAll('button, a.mud-button-root, [role=button], [role=tab]')]
        .map((b) => (b.innerText || b.title || b.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' '))
        .filter(Boolean),
      inputs: [...document.querySelectorAll('input, select')].map((i) => ({
        type: i.type, value: i.type === 'password' ? '' : i.value,
        label: i.closest('.mud-input-control')?.querySelector('label')?.innerText || '',
      })),
      tables: [...document.querySelectorAll('table')].map((t) => ({
        headers: [...t.querySelectorAll('thead th')].map((th) => th.innerText.trim()),
        rows: t.querySelectorAll('tbody tr').length,
        sample: [...t.querySelectorAll('tbody tr')].slice(0, 3).map((tr) => [...tr.cells].map((c) => c.innerText.trim())),
      })),
    }));
    await writeFile(`${OUT}${name}.json`, JSON.stringify(info, null, 2));
    console.log(`\n=== ${p} → ${name}.*`);
    console.log(JSON.stringify(info, null, 1).slice(0, 4000));
  }
} finally {
  await browser.close();
}
