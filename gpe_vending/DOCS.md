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

## Sklad mimo automat

V postranním panelu je stránka **Sklad automatu** (zapni u doplňku „Zobrazit v postranním panelu“).
Slouží k vedení zásob, kterými automat doplňuješ. Všechno se zadává ručně, doplněk sám žádný doklad nevytváří.

- **Příjemka** – zboží, které přibylo do skladu. Nepovinně dodavatel, cena za kus bez DPH a sazba DPH;
  z řádků s cenou se počítá průměrná nákupní cena zboží, řádky bez ceny se do ní nepočítají.
- **Výdejka** – zboží, které ze skladu ubylo; u dokladu zvolíš důvod (do automatu, odpis, vratka dodavateli, jiné).
  Nahoře v záložce „Nový doklad“ je seznam doplnění automatu stažených z portálu. Zaškrtni ta, která chceš
  zapsat jedním dokladem, a dej „Vytvořit koncept“ – počty zkontroluješ a uložíš ty. Doplnění, které zapisovat
  nechceš, označ „Nepárovat“.
- **Inventura** – napíšeš skutečný počet kusů, rozdíl se zapíše sám.
- **Načíst ze souboru** – u příjemky předvyplní položky ze souboru CSV se sloupci `Zboží;Kusů;DPH %;Cena/ks s DPH;Cena/ks bez DPH`
  (ceny a DPH jsou nepovinné). Hodí se pro první naskladnění.
- **Export do Excelu** – tlačítko je u seznamu zboží, u nákupního seznamu, u dokladů (vezme právě nastavený filtr)
  a v každém rozbaleném dokladu. Soubory jsou nastavené na tisk na šířku stránky A4.
- **Doklady** – historie; doklad jde opravit (původní se stornuje a nahradí) nebo stornovat. Nic se nemaže.

Seznam zboží se bere z automatu (tlačítkem „Načíst teď“ ho stáhneš hned), další zboží jde přidat ručně. U výdejky se jen pro informaci ukazuje,
kolik kusů v automatu chybí. Data jsou v souboru `sklad.json` ve složce nastavení doplňku
(`addon_configs`), jsou součástí zálohy doplňku a jdou stáhnout jako CSV.

**Nákup** – nákupní seznam. Položky přidáváš tlačítkem „Přidat položku“, nebo si necháš seznam navrhnout:
doplněk si ukládá prodeje po dnech, počítá, kolik kusů se čeho prodá za den, a navrhne dokoupit tolik,
aby sklad spolu s obsahem automatu vystačil na zvolený počet dní (výchozí 14). Co naskladníš příjemkou, ze seznamu zmizí.
Dokud není aspoň týden vlastní historie, počítá se z prodejů za tento měsíc (pokud je zapnutý senzor
„Tržba tento měsíc“), jinak z toho, co je k dispozici.

**Marže** – u zboží s nákupní cenou: prodejní cena z automatu minus průměrná nákupní cena, v Kč a v % z prodejní ceny.
Plátce DPH (volba v nastavení) porovnává ceny bez DPH, neplátce ceny s DPH. **Hodnota skladu** = kusy × průměrná nákupní cena bez DPH.

Senzor **Nákupní seznam** ukazuje počet druhů zboží k nákupu (rozpis v atributu `polozky`).
Senzor **Sklad** (zařízení GPE Vending) ukazuje celkový počet kusů, v atributu `polozky` je rozpis po zboží.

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
