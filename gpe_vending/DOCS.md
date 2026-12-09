# GPE Vending (A5Web)

Doplněk se pravidelně přihlásí do portálu IMA A5Web (např. `gpe.vending.ima.cz`), přečte
stav skladu automatu a dnešní prodeje a vytvoří z nich entity v Home Assistantu.

Portál nemá veřejně dostupné API a data posílá jen do prohlížeče, proto doplněk
obsahuje Chromium. Běží jen pár sekund při každém stahování.

## Co potřebuješ

1. **MQTT broker** – doplněk *Mosquitto broker* (Nastavení → Doplňky → Obchod) a integraci
   *MQTT* (Nastavení → Zařízení a služby; HA ji po instalaci Mosquitta nabídne sám).
   Připojení k brokeru si doplněk vezme z Home Assistantu automaticky.
2. Přihlašovací jméno a heslo do portálu.

## Nastavení

Vše je na záložce **Konfigurace**:

| Volba | Význam |
|---|---|
| Uživatelské jméno, Heslo | Přihlášení do portálu |
| Automaty | Nech prázdné = všechny automaty na účtu |
| Interval stahování | V minutách (min. 5, doporučeno 15–60) |
| Stahovat od / do | Denní okno, mimo které se nestahuje |
| Hranice „dochází“ | Kolik % kapacity už znamená „dochází“ |
| Tržba dnes / včera / tento týden / tento měsíc | Přepínače: pro která období chceš senzor tržby |
| Senzor skladu pro každé zboží | Senzor s % pro každou položku (výchozí zapnuto) |
| Senzor dnešního prodeje pro každé zboží | Počet ks za dnešek pro každou položku (výchozí vypnuto) |

Po uložení doplněk restartuj. Průběh je vidět na záložce **Protokol**.

## Entity

Zařízení **GPE Vending**: tlačítko *Stáhnout teď*, *Poslední aktualizace*, *Chyba stahování*
(v atributu je text chyby).

Zařízení pro každý automat:

- **Zaplnění** (%) – celý automat
- **Dochází zboží** (zap/vyp) a **Docházející položky** (počet; seznam v atributech `polozky` a `text`)
- **Vyprodané položky**
- **Dnešní tržba**, **Tržba včera**, **Tržba tento týden**, **Tržba tento měsíc** (Kč) – podle výběru v konfiguraci;
  atributy `ks`, `polozky` (rozpis po zboží), `od`, `stazeno`. „Dnes“ se stahuje při každé kontrole, ostatní
  období jednou denně (ráno, po restartu doplňku a po stisku *Stáhnout teď*) – týden a měsíc tedy
  během dne nezahrnují nejnovější dnešní prodeje.
- **Dnešní prodeje** (ks)
- **Připojení**, **Stav**, **Poslední transakce**
- **Sklad <zboží>** (%) – atributy `stav`, `kapacita`, `chybi`, `dochazi`

## Příklad upozornění

```yaml
automation:
  - alias: Automat – dochází zboží
    trigger:
      - platform: state
        entity_id: sensor.muj_automat_dochazejici_polozky
    condition: "{{ trigger.to_state.state | int(0) > trigger.from_state.state | int(0) }}"
    action:
      - service: notify.mobile_app_tvuj_telefon
        data:
          title: Automat – dochází zboží
          message: "{{ state_attr(trigger.entity_id, 'text') }}"
```

(Přesné ID entity najdeš v Nastavení → Zařízení a služby → MQTT → zařízení automatu.)

## Důležité

- Stav skladu počítá portál: od maxima odečítá prodeje a po doplnění vrací na 100 %.
  Správně je tedy jen tehdy, když se doplnění v systému zaznamená.
- Doplněk při každém stahování přepne Statistiky prodejů na interval „Dnes“ –
  uvidíš to i ty při dalším otevření portálu.
- Když přihlášení selže, doplněk to zkusí znovu v čistém prohlížeči. Při chybném hesle
  hned skončí, aby se nezamkl účet. Snímky neúspěšných pokusů jsou ve složce
  `/addon_configs/…_gpe_vending/debug/`.
