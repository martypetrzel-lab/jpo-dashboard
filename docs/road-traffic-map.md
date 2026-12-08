# Doprava na mapě FireWatch

Jedna mapa OpenStreetMap, samostatné vrstvy **HZS / Doprava / Vše**. Doprava používá vlastní filtr kategorií a seznam v zobrazené oblasti; datum HZS nemění aktuální dopravní hlášení. Husté dopravní body se při oddálení seskupují, zásahové značky používají dosavadní pravidla. Dopravní data se nepřidávají mezi výjezdy, do databáze zásahů, souhrnů ani na Facebook. Kliknutí na hlášení otevírá detail na mapě, případně odkaz na originál.

Provozní přepínač **FIREWATCH_TRAFFIC_RSS=1** zapnout až po potvrzení dostupnosti, struktury a podmínek veřejného zobrazení konkrétního zdroje ŘSD. Bez přepínače FireWatch nepoptává RSS a dopravní ovládání je skryté. Testovací RSS je syntetické, není součástí produkčních dat. Odkaz na zadané RSS se při ověření z cloudového prostředí vrátil HTTP 503; formát živého feedu není zatím potvrzen.

- Připravena podpora RSS 2.0 s deklarovanou polohou GeoRSS point/line nebo WGS84 Geo lat/long. Pokud RSS neobsahuje strojovou polohu, položka nemá mapový bod. Pokud zdroj poskytuje jen popisy bez souřadnic, ověřit autorizovaný feed NDIC s geometrií (např. DATEX II), neodhadovat adresy z textu.
- Mapová cache je pět minut a při výpadku označí poslední známá hlášení jako zastaralá, po 20 minutách je skryje. Zdroj i čas aktualizace jsou vidět. FireWatch nezpřístupňuje surové XML.
- Nezávisle na dopravě: filtr **Poloha → Jen přesné** ukazuje spolehlivě doložené body. Bod uprostřed obce nebo městské části zůstává orientační; citlivé případy jako transport pacienta nemají na veřejné mapě přesný bod.
