# Orientační přiřazení obce k veřejné plzeňské mapě
Zdroj hranic: [ČÚZK, RÚIAN (Obec)](https://ags.cuzk.gov.cz/arcgis/rest/services/RUIAN/MapServer/12), stav ověření 21. 12. 2026. Licence [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Úpravy: výřez Plzeňského kraje, převod do WGS84 a převod na konzervativní mřížku.
`scripts/generate-plzen-ruian-grid.py` reprodukuje výstup z dotazu, jehož úplné URL obsahuje soubor. JSON je zmenšen pomocí `gzip -n -9`.
Přidělujeme pouze obec a okres, jestliže celá buňka leží uvnitř jediné obce. Hraniční a nejednoznačné oblasti vynecháváme. Nepřebíráme soukromé adresy ani přesné souřadnice do databáze; pro vybrané kategorie zobrazený bod zůstává orientační.
