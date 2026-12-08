# Poplachové plány a výjezdy

FireWatch prioritně ukazuje jednotky uvedené přímo u události zdrojem. Tam, kde chybí, může u požáru samostatně zobrazit **Předurčené jednotky podle plánu**. Nejde o potvrzené vyslání, účast ani přítomnost na místě; plán nenahrazuje operační rozhodnutí a nic se nezapisuje do skutečného seznamu jednotek ani do statistik výjezdů.

Pokud událost nemá ověřený stupeň poplachu, zobrazený I. stupeň je jen výchozí výpis z plánu, nikoli odhad stupně události. Dopravní nehody, záchrany a další nepožární typy do pilotu nepatří. Zvláštní objekty, silnice a stupně s jiným plánem se nesmí doplňovat obecným seznamem.

## Zdroje

- [Oficiální rozcestník HZS ČR](https://hzscr.gov.cz/ppp).
- [Středočeský kraj](https://sbirkapp.gov.cz/detail/SPPJYM7C26Q4AVPS), [Praha](https://sbirkapp.gov.cz/detail/SPPTON5WEFEZFYRK), [Pardubický](https://sbirkapp.gov.cz/detail/SPPQ5Q5CHRRZKY4U), [Plzeňský](https://sbirkapp.gov.cz/detail/SPPKCQFRFXOQIQPI) a [Vysočina](https://sbirkapp.gov.cz/detail/SPPQ24UU5RVBSNGI): odkazy na krajská nařízení; rozsah ověřených příloh a obcí je uveden níže.
- [Ústecký kraj, nařízení 2/2025](https://www.kr-ustecky.cz/pozarni-ochrana-narizeni-usteckeho-kraje-1): ověřené příklady z přílohy pro konkrétní části obce. HZS uvádí, že skutečné aktuální zařazení podle akceschopnosti je u KOPIS. Pokud událost část obce neuvádí, Ústeckou přílohu nelze automaticky zobecnit.
- [Výpis HZS Jihomoravského kraje](https://www.krizport.cz/ostatni/pro-jsdh/vypis-z-pozarniho-poplachoveho-planu-jmk): příloha 1b datovaná 14. dubna 2026, oddělené přílohy pro dálnice, dopravní nehody a zvláštní objekty.
- Podklady mimo veřejnou evidenci se do veřejného webu nepřenášejí. Rozšíření pilotu vyžaduje ověření platnosti, zdroj, verzi a jednoznačnou vazbu na obec i případnou část obce.
- Další dohledané oficiální rozcestníky a předpisy: [Jihočeský](https://www.kraj-jihocesky.cz/cs/dokument-detail/1954), [Karlovarský](https://sbirkapp.gov.cz/vydavatel/siqbxt2?ordering=4a), [Liberecký](https://www.kraj-lbc.cz/urad/odbory/odbor-kancelare-hejtmana/oddeleni/oddeleni-krizoveho-rizeni/pozarni-ochrana-narizeni-libereckeho-kraje), [Královéhradecký](https://sbirkapp.gov.cz/detail/SPPUYGZCCGPJYTOQ), [Zlínský](https://sbirkapp.gov.cz/vydavatel/scsbwku?hlavni_typ=pp), [Olomoucký](https://sbirkapp.gov.cz/detail/SPPXVWQAGPCT6RN4) a [Moravskoslezský](https://sbirkapp.gov.cz/detail/SPP3M75XXMWX3MPC). Odkaz na novelu nebo nařízení není totéž co ověřený výpis předurčenosti pro obec.

## Rozšířené veřejné pokrytí v detailu

| Území | Zobrazené údaje | Zdroj |
| --- | --- | --- |
| Pardubický kraj | I. stupeň pro 421 obcí se spolehlivě čitelným řádkem; dvojice obec a okres ověřené proti RÚIAN. | [Veřejný výpis města Pardubice s přílohou](https://pardubice.eu/data/files/3d/2a4/f630dcf8449aaaf53123ec259eda0197d8b/narizeni-pk-3-2023-pozarni-poplachovy-plan.pdf), [nařízení č. 3/2023](https://sbirkapp.gov.cz/detail/SPPQ5Q5CHRRZKY4U), účinné 1. 1. 2024 |
| Kraj Vysočina | I. stupeň v 685 obcích aspoň pro některou jejich část. Pokud se seznamy pro části obce liší, vyžaduje se jednoznačná shoda části. | [Příloha 1 k nařízení č. 5/2019](https://sbirkapp.gov.cz/detail/SPPQ24UU5RVBSNGI/text#page=7), účinné od 15. 1. 2020 |
| Středočeský kraj | Nehvizdy (I., II., III. a zvláštní), Osov (I.) z veřejných obecních vyhlášek. | [Nehvizdy, příloha 1 k vyhlášce č. 3/2024](https://sbirkapp.gov.cz/detail/SPPOBPJYLBYYODFG/prilohy/10302), [Osov, čl. 8 vyhlášky č. 4/2024](https://osov.cz/documents/upload/pozarni-rad-obce.pdf#page=4) |
| Ústecký a Jihomoravský kraj | Dosavadní jednotlivé výpisy pro ověřené obce/části. | Viz zdroje výše. |

Zveřejněné dokumenty mohou být starší než operativní změny u KOPIS. Pokud pro dané místo, stupeň nebo druh zásahu neexistuje spolehlivá shoda, FireWatch jednotky neodhaduje. Doložený stupeň události má přednost před výchozím I.; pokud je k dispozici novější ověřený stupeň v aktualizaci od HZS, zobrazí se příslušný plán pro něj. Nic z toho nemění záznamy zásahů, přehled zúčastněných jednotek ani statistiky.

Reprodukce dat pro Pardubický kraj a Vysočinu: u uvedených PDF použít `pdftotext -layout` a následně `python3 scripts/import-dispatch-plans.py pardubicky-layout.txt vysocina-layout.txt`. SHA-256 zdrojových PDF: Pardubický `ce6a7684830f4cd617d3528ba10e06e2e5175fee45b56dbe43d100c6703c902c`, Vysočina `530dde587ddf92f5c7a416fc0f2d03856df261a1e75b4cd98a4b96524fd6b849`. Při změně dokumentu je potřeba znovu ověřit rozložení stran, názvy a kontrolní případy.
