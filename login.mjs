// Krok 1: ověřit přihlášení a zmapovat administraci.
// Výstup jde do ./out/ : screenshot + HTML + text úvodní stránky a seznam položek menu.
// Podle toho pak dopíšeme stahování konkrétních přehledů (stavy zásob, CSV export…).
import { writeFile } from 'node:fs/promises';
import { login, dumpPage, OUT } from './gpe_vending/app/gpe.mjs';

const { browser, page } = await login();
try {
  await dumpPage(page, 'home');

  // Posbírat navigaci (MudBlazor menu + běžné odkazy) a tlačítka typu Export/CSV/Excel.
  const nav = await page.evaluate(() => {
    const items = [...document.querySelectorAll('a[href], .mud-nav-link, .mud-nav-group button')].map((el) => ({
      text: (el.innerText || el.textContent || '').trim().replace(/\s+/g, ' '),
      href: el.getAttribute('href') || null,
    }));
    const exports = [...document.querySelectorAll('button, a')]
      .map((el) => (el.innerText || el.title || el.getAttribute('aria-label') || '').trim())
      .filter((t) => /export|csv|excel|xls|stáhn|download|tisk/i.test(t));
    return { items: items.filter((i) => i.text || i.href), exports };
  });
  await writeFile(`${OUT}nav.json`, JSON.stringify(nav, null, 2));

  console.log('\nMenu / odkazy:');
  for (const i of nav.items) console.log(`  - ${i.text || '(bez textu)'}  ${i.href ?? ''}`);
  if (nav.exports.length) console.log('\nTlačítka pro export:', nav.exports.join(', '));
  console.log(`\nHotovo. Podívej se do ${OUT}`);
} finally {
  await browser.close();
}
