# Zprávy ze zásahů (pilot pro Středočeský kraj)

- Veřejná záložka pod Reporty a archiv: `/?view=dispatchStories`. Správce vidí sekci **Redakce: dohledávání a publikace**. Ve výchozím stavu nabízí nedávné zásahy s ověřeným stupněm II, III nebo zvláštním stupněm a již dohledávané události. Další lze najít obcí nebo ID.
- Běh kontroluje nanejvýš čtyři nedávné kandidáty každých deset minut, opakování jednoho zásahu nejdřív po dvaceti minutách. Používá pouze veřejné zpravodajství HZS Středočeského kraje, nikoli oficiální výjezdový kanál určený pro ESP. Vzdálené URL mají pevný povolený původ a tvar; dokládají návrh, nic nespouštějí. Výrazně úsporná kontrola bez externího AI klíče.
- Shoda obce, místního data a typu je podklad pro ruční ověření, nikoli oficiální propojení databází. Dvě možné události či dva odpovídající články potlačí nevydaný návrh. Chybějící nebo starší článek lze zpracovat ručně, s doloženým odkazem.
- Správce upraví text, otevře zdroj a potvrdí kontrolu. Až stisk **Zveřejnit na webu** přidá veřejný záznam do časové osy. Případná chyba se dá stáhnout z webu; stažení vyprázdní veřejnou časovou osu, nesmaže výjezd. Návrh není veřejný. Další schválené aktualizace se přidávají k témuž výjezdu.
- Každá aktualizace uvádí zdroj textu. Pokud má ověřený článek HZS fotografii, návrh obsahuje samostatný odkaz na originál a kredit; na FireWatch je ve výchozím stavu vlastní označená ilustrace. Přímé zobrazení snímku z podporovaného webu HZS musí zvolit správce a potvrdit svolení nebo licenci. Zvenčí se nepřebírají žádné soubory a Facebook není zdroj pro automatické čtení ani cílem publikace. Tlačítko kopíruje text a zdroje do schránky. Ranní přehled a příjem ESP se nemění.
- Samostatná tabulka `dispatch_editorial` má vazbu na existující výjezd, samotné údaje výjezdu se nemění. `DISPATCH_EDITORIAL_AUTO=0` vypíná automatické dohledávání bez odstranění záložky nebo publikovaných zpráv. Zápisy chrání existující přihlášení správce a kontrola původu požadavků.

## Automatické zveřejnění na webu

První zpráva k novému zásahu ve Středočeském kraji s ověřeným II., III. nebo zvláštním stupněm se po jednoznačné shodě článku HZS zveřejní přímo ve FireWatch. Pilotní výjimka pro zásah Osov vyžaduje konkrétní originál HZS. Pokud chybí jednoznačná shoda, nic se automaticky nezveřejní. Hotová zpráva se neduplikuje a další aktualizace zůstávají k redakční kontrole. Staženou zprávu automat znovu nevydá.

Automaticky se zobrazí ilustrační grafika. Najde-li agent originální fotografii, připojí zdroj a odkaz; snímek může správce zobrazit v souladu se získanou licencí. Publikace na web nemá přístup k Facebooku a nemění ranní přehled.

`DISPATCH_EDITORIAL_WEB_PUBLISH=0` vypíná automatické vydávání a ponechá automatické dohledávání návrhů.

## Další veřejné zdroje

Doplňkové hledání kontroluje iROZHLAS a Hasičovo.cz. Pro Nehvizdy navíc kontroluje aktuality SDH Nehvizdy a RSS městského iKurýru. Dostupné výsledky, které sedí podle obce, typu a dne (nejvýš následující den), jsou v administraci u výjezdu pod **Další nalezené články (ke kontrole)**. Nehvizdy nemají výjimku: automatické dohledávání spouští jen ověřený II., III. nebo zvláštní stupeň. Menší zásah lze dohledat ručně. Doplňkové zdroje samy nemohou odemknout automatické zveřejnění. Nejde o prohledávání celého internetu ani soukromých profilů. `DISPATCH_EDITORIAL_EXTRA_SOURCES=0` vypíná doplňkové zdroje.
