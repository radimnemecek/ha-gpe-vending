# Changelog

## 0.11.6
- Oprava opakovaných notifikací „Automat – dochází“: portál občas vykreslí tabulku hlídání posunutou a doplněk pak přečetl kritické množství jako nesmysl (např. „3 / 5“ jako 35). Senzor „Docházející položky“ pak skákal mezi 2 a 44 položkami a každý skok nahoru poslal notifikaci i bez nákupu. Kritické množství se teď bere jen jako čisté číslo a jen když je menší než kapacita.

## 0.11.5
- Oprava prodejů: předvolby portálu („Dnes“, „Tento týden“, „Tento měsíc“) končí o hodinu dřív (portál počítá „teď“ v UTC), takže chyběly prodeje z poslední hodiny. Doplněk teď zadává vlastní interval v českém čase. Na portálu proto po stažení zůstane nastavený „Vlastní interval“.

## 0.11.4
- Obsah automatu se čte ze záložky „Zboží“ u automatu (všechny pozice), ne jen z „Hlídání naplnění“. Dřív chybělo zboží, které nemá v portálu zapnuté hlídání (např. Hobžovy brambůrky, Alaska, Pocky, DrWitt) – ve skladu se ukazovalo „není“ a nepočítalo se do zaplnění ani do upozornění, že dochází.

## 0.11.3
- Údaj „V automatu: není“ je zase běžným černým písmem.

## 0.11.2
- Údaj „V automatu“ je barevný: plný zeleně, něco chybí oranžově, vyprodáno červeně, zboží mimo automat šedě.

## 0.11.1
- Na širší obrazovce se údaje u zboží (ceny, marže…) řadí vedle sebe podle obsahu a hodnoty se nezalamují.
- V doplněních automatu jsou počty u položek barevně: doplněno zeleně, vyndáno oranžově.
- Kliknutí na zboží ve Skladu rozbalí jeho pohyby přímo pod řádkem (dřív přepínalo do Dokladů).
- Stejné přehledné údaje (skladem, v automatu, ceny) jsou i u položek dokladu, v inventuře a ve výběru položky.

## 0.11.0
- „Načíst teď“ a čas posledního stažení jsou nad záložkami, takže jsou po ruce všude.
- Řazení seznamů (podle čeho + vzestupně/sestupně): zboží ve skladu (kusy, automat, marže, cena, hodnota), doklady,
  nákupní seznam, inventura i výběr zboží. Volba se pamatuje.
- Příjemka a výdejka se skládají po položkách tlačítkem „Přidat položku“; v příjemce může být stejné zboží víckrát,
  každé s jinou cenou. Inventura dál ukazuje celý seznam.
- Nákupní seznam je nově výslovný seznam: položky se přidávají ručně, nebo ho jde nechat navrhnout podle prodejů
  na zvolený počet dní. Dřívější ruční „0 = nekupovat“ se zahodí; senzor nákupu ukazuje jen to, co je na seznamu.
- Údaje u zboží (skladem, v automatu, prodej za den, vystačí na, doporučeno, ceny, marže) jsou přehledně
  jako popisek s hodnotou místo jedné řádky textu.
- Oprava: datum a poznámka v dokladu se na telefonu nepřekrývají.

## 0.10.0
- Sklad bere seznam zboží z katalogu na portálu (Zboží → Katalog zboží), ne jen z toho, co je právě ve spirálách.
  Katalog se stahuje jednou denně a při „Načíst teď“. Zboží se dál páruje podle názvu – portál u skladu automatu,
  prodejů ani doplnění jiné označení neukazuje.

## 0.9.0
- Příjemku jde načíst ze souboru CSV (tlačítko „Načíst ze souboru“ u položek dokladu): sloupce Zboží, Kusů
  a volitelně DPH %, Cena/ks s DPH, Cena/ks bez DPH. Zboží, které ve skladu ještě není, se po potvrzení přidá.
  Nic se neuloží samo, doklad se jen předvyplní ke kontrole.

## 0.8.0
- Export do Excelu (.xlsx) připravený k tisku: stav skladu, nákupní seznam se sloupcem na odškrtávání,
  doklady podle právě nastaveného filtru a každý doklad zvlášť (tlačítko v rozbaleném dokladu).

## 0.7.0
- Sjednocený vzhled celé stránky skladu: každá karta má hlavičku s názvem, hledání a filtry jsou uvnitř karty se seznamem,
  všechna pole a tlačítka mají stejnou výšku a zaoblení, stavy (stornováno, nepárováno, zapsáno dokladem, koupit)
  se ukazují stejným štítkem.
- Pohyby mají všude stejné barvy: přírůstek zeleně, úbytek oranžově, záporný stav skladu červeně.
- Nadpis „Sklad“ nad záložkami je pryč (název už je v hlavičce Home Assistantu).

## 0.6.3
- Sekce „Doplnění automatu“ jde sbalit kliknutím na hlavičku.
- Hledání v doplněních automatu podle zboží, čísla dávky nebo data.
- Úhlednější seznam doplnění: stav vyřízených jako štítek, menší tlačítko „Vrátit k párování“, víc místa mezi řádky.

## 0.6.2
- Hezčí zaškrtávátka u doplnění automatu; vybraný řádek je podbarvený.

## 0.6.1
- Neplátce DPH (vypnutá volba „plátce DPH“): hodnota skladu, hodnota zboží v automatu, průměrná nákupní cena
  i marže se počítají z nákupních cen s DPH.

## 0.6.0
- Sklad: doplněk stahuje z portálu záznamy o doplnění automatu (Zařízení → Doplnění) a v záložce „Nový doklad“
  je nabízí k zapsání. Zaškrtneš jedno nebo víc doplnění a vytvoříš z nich koncept výdejky; doplněné a odebrané
  kusy se u každého zboží sečtou. Zboží, kterého se z automatu víc vyndalo, se nabídne jako koncept příjemky bez ceny.
- Nic se neukládá samo: doplnění se označí jako vyřízené až uložením dokladu. Storno dokladu ho vrátí mezi nevyřízená.
  Doplnění, které zapisovat nechceš, jde označit „Nepárovat“.
- Senzor „Sklad“ má nový atribut `nesparovana_doplneni`.
- Tlačítko „Předvyplnit podle toho, co v automatu chybí“ je nahrazené koncepty z doplnění.

## 0.5.2
- Nákup: vedle výpočtu systému jde zadat vlastní počet kusů (0 = nekupovat). Platí pro stránku i senzor „Nákupní seznam“;
  po naskladnění zboží příjemkou se vlastní počet zruší.
- Hodnota zboží v automatu a celková hodnota (sklad + automat) na stránce Sklad a v atributech senzoru „Sklad“.
- Oprava chybějícího horního okraje první karty na záložkách Sklad a Nákup; bez modrého rámečku kolem aktivní záložky.

## 0.5.1
- Záložka Nákup: přepínač místo zaškrtávacího políčka.

## 0.5.0
- Nová záložka „Nákup“: nákupní seznam podle rychlosti prodeje, skladu a stavu automatu; nastavitelný počet dní zásoby.
- Marže u zboží (prodejní cena z automatu proti průměrné nákupní ceně) a hodnota skladu.
- Výdejka má důvod (do automatu, odpis, vratka dodavateli, jiné) a tlačítko pro předvyplnění podle toho, co v automatu chybí.
- Doklady: filtr podle typu, měsíce a zboží; kliknutím na zboží ve skladu se zobrazí jeho pohyby.
- Nový senzor „Nákupní seznam“; senzor „Sklad“ má navíc atributy `doplnit` a `hodnota`.
- Nová volba „Jsem plátce DPH“ (ovlivňuje výpočet marže).

## 0.4.2
- Přehlednější seznam dokladů: barevné odlišení typu, stornované doklady šedě se štítkem místo přeškrtnutí.

## 0.4.1
- Příjemka: čtyři propojená cenová pole (za kus bez DPH / s DPH, celkem bez DPH / s DPH). Vyplníš kterékoli,
  ostatní se dopočítají; ukládá se jen cena za kus bez DPH.
- Cenová pole přes celou šířku řádku, upravený výběr sazby DPH.

## 0.4.0
- Příjemka: nepovinný dodavatel, cena za kus bez DPH a sazba DPH. Součty na dokladu a v exportu CSV.
- Průměrná nákupní cena zboží (vážený průměr jen z řádků příjemek s vyplněnou cenou) na stránce Sklad
  a v atributech senzoru „Sklad“.
- Tlačítko „Načíst teď“ na stránce Sklad: ruční stažení seznamu zboží a stavu automatu bez čekání na interval.

## 0.3.0
- Nová stránka „Sklad automatu“ v postranním panelu: ruční příjemky, výdejky a inventury zboží mimo automat
  (jen zboží a počet kusů), historie dokladů se stornem a opravou, export do CSV.
- Nový senzor „Sklad“ (celkem kusů, rozpis po zboží v atributech).

## 0.2.2
- Ikona a logo doplňku.

## 0.2.1
- Výběr období tržeb jako čtyři přepínače s českými názvy (místo seznamu `dnes`, `vcera`…).

## 0.2.0
- Volba „Senzory tržeb za období“: dnes, včera, tento týden, tento měsíc (rozpis v atributech).
  Období kromě „dnes“ se stahují jen jednou denně.

## 0.1.1
- Výchozí hodnoty: interval 15 min, stahování 07:00–20:30.

## 0.1.0
- První verze: sklad, docházející zboží, dnešní prodeje, stav automatu.
