# GPE Vending – doplněk pro Home Assistant + vývojové skripty

Repozitář doplňků pro Home Assistant. Doplněk je ve složce [`gpe_vending/`](gpe_vending/),
návod pro uživatele v [`gpe_vending/DOCS.md`](gpe_vending/DOCS.md).

## Instalace do Home Assistantu

**A) Lokální doplněk (bez GitHubu)**
1. Nainstaluj doplněk *Samba share* nebo *Advanced SSH & Web Terminal*.
2. Zkopíruj celou složku `gpe_vending` do složky `addons` na HA (`/addons/gpe_vending`).
3. Nastavení → Doplňky → Obchod → ⋮ → *Zkontrolovat aktualizace*. V sekci *Místní doplňky*
   se objeví „GPE Vending (A5Web)“ → Instalovat (HA si obraz sestaví sám, trvá několik minut).

**B) Přes GitHub**
1. Nahraj tento repozitář na GitHub a v `repository.yaml` a `gpe_vending/config.yaml` nahraď `radimnemecek`.
2. Nastavení → Doplňky → Obchod → ⋮ → *Repozitáře* → vlož adresu repozitáře.

Pak: záložka Konfigurace → jméno a heslo → Spustit.

## Vývoj na počítači

Web je Blazor Server (data jen přes websocket), proto se ovládá headless Chromem (Playwright).

1. `cp .env.example .env`, vyplň `GPE_USER` a `GPE_PASS`
2. `npm install && npx playwright install chromium`

- `npm run run` – sklad + dnešní prodeje do konzole a `out/data/` (JSON, CSV)
- `npm run login` / `npm run login:headed` – test přihlášení
- `npm run explore -- <cesta>` – uloží strukturu libovolné stránky portálu

Zdroj dat (`gpe_vending/app/`):
- `gpe.mjs` – přihlášení s opakováním v čistém prohlížeči
- `data.mjs` – `listMachines`, `getStock(page, id)`, `getSales(page, 'Dnes')`
- `main.mjs` – smyčka doplňku a MQTT discovery

Sestavení obrazu ručně:
`docker build --build-arg BUILD_FROM=ghcr.io/home-assistant/aarch64-base:3.21 -t gpe-vending gpe_vending`
