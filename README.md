# 🥣 Rozszerzify — dieta niemowlaka

PWA do śledzenia rozszerzania diety malucha. Prosty workflow: po każdym
podaniu nowego jedzenia tapnij **+1** i zaznacz, jak smakowało. Po 15
próbach (cel domyślny) wiesz, czy dziecko coś lubi. Ranking smaków pokazuje,
co mu najbardziej podchodzi.

## Stack

| Warstwa | Technologia |
|---|---|
| Backend | Go + chi + lib/pq + JWT (bcrypt) |
| Frontend | Preact + Vite + vite-plugin-pwa |
| Baza | wspólny PostgreSQL mikr.us (`psql01.mikr.us`, tabele `rz_*` obok rybaspotting) |
| Deploy | nginx + systemd + Cloudflare Tunnel (rozszerzify.dom3k.pl) |

## Funkcje

- **+1 po każdym posiłku** — duży przycisk, zero klikania w menu
- **Ocena próby 1–4**: 😖 nie smakuje · 😐 zjada, ale niechętnie · 🙂 smakuje · 🤩 bardzo smakuje
- **Cel prób** (domyślnie 15) — pasek postępu na każdym produkcie
- **🍲 Dania (posiłki)** — danie to zestaw istniejących produktów (np. „słoiczek
  dynia-marchewka-ziemniak + kasza manna”); jedno tapnięcie **+1** przy daniu
  zwiększa licznik dania **i każdego produktu w składzie**, a historia produktu
  oznacza próbę jako „🍲 próba z dania «…»”. Lista dań to **jedna linia na
  danie** (nazwa + ostatnia minka); skład rozwija się tapnięciem w nazwę, a
  licznik prób i pasek celu zniknęły z tej listy — danie je się w całości, nie
  „na próby”. Skład widać też w szczegółach dania oraz na karcie produktu
  („składnik dań: …”). Brakującego produktu nie trzeba dodawać osobno: w
  pickerze składu jest **„＋ Nowy produkt”** (nazwa + kategoria), który od razu
  trafia na listę i do składu — formularz dania zostaje wypełniony
- **🍯 „Podane z czymś jeszcze?” (dodatki do jednego posiłku)** — arkusz
  oceny dania ma rozwijany wybór produktów: kaszka z bananem podana z masłem
  orzechowym i owocami to **jeden wpis** — danie + dodatki. Dodatki dostają
  własną próbę (licznik i „ostatnia próba”), pokazują się pod daniem w
  „Ostatnie” z etykietą **dodatek**, a historia produktu mówi „🍯 podane z
  daniem «…»”. **Nie zmieniają przepisu dania** i nie tworzą nowej kombinacji:
  kolejne podanie tej samej kaszki z innymi dodatkami to znów jedna linia bez
  nowego dania. Ten sam produkt (np. banan będący składnikiem i dodatkiem)
  liczy się raz. Dodatki można też dorzucić/odjąć później przez **✏️ Popraw
  posiłek** w „Ostatnie”
- **🍲 „Zjedzone z czymś jeszcze?”** — arkusz oceny ma link, który otwiera
  formularz nowego dania z **tym produktem już w składzie**: dorzucasz drugą
  rzecz (np. kaszkę), nazywasz posiłek i od tej pory logujesz go jednym
  tapnięciem — zamiast zapisywać pół prawdy („sam słoiczek”). Gdy nie chcesz
  nowego dania, użyj dodatków opisanych wyżej
- **➕ Dodanie produktu bez próby** — „＋ Nowy produkt” na liście jedzenia oraz
  link w wyszukiwaniu prowadzą do pełnego formularza, więc dodanie produktu nie
  wymaga zapisania żadnej próby
- **🍲 Dania z dań** — danie może zawierać inne danie („zupka na rosole”):
  zjedzenie zupki daje +1 zupce, rosołowi i wszystkim produktom obu dań.
  Ten sam produkt w kilku miejscach składu liczy się **raz** (jedna próba na
  zdarzenie). Cykle są zablokowane (danie nie może zawierać samo siebie, ani
  pośrednio), a limity pilnują rozdmuchiwania: głębokość 3 poziomy, max 20
  bezpośrednich składników, 40 produktów i 24 dań po rozwinięciu
- **🏆 Ranking smaków** — średnia ocen, medale dla top 3
- **📊 Tydzień (dashboard)** — osobna zakładka z podsumowaniem ostatnich 7 dni:
  ile razy na stole było **mięso** (🍗), **ryby** (🐟) i **jajko** (🥚) oraz
  jakie **zboża** (kasze i płatki) pojawiły się w które dni — z sumą tygodnia i
  listą dzień po dniu ("dziś", "wczoraj", …). Jajko rozpoznawane jest po nazwie
  produktu ("jajko (całe)", "żółtko jaja"…), bo to produkt, nie kategoria
- **🔍 Filtr na listach** — każda lista ma własną szukajkę: **Jedzenie** filtruje
  produkty po nazwie i po daniach, w których produkt jest składnikiem
  ("kasza" znajduje i produkt, i dania z kaszą), a **Dania** po nazwie dania
  i po składnikach (ta sama zasada co w wielkim „+”: "marchewka" znajduje
  „kasza z marchewką”); filtr działa we wszystkich trybach sortowania i
  znika jednym „×”
- **🍗 Mięso i ryby to osobne kategorie** — dawna kategoria "mięso i ryby"
  została rozbita na "mięso" (🍗) i "ryby" (🐟); przy starcie serwer przenosi
  produkty starych kont po nazwie (łosoś, dorsz, zupa rybna → *ryby*; reszta →
  *mięso*, a produkty z jajkiem — np. "żółtko jaja" — do *nabiału*) i usuwa
  pustą kategorię. Nowe konta dostają od razu rozdzielone kategorie; startowa
  lista produktów też ma osobno mięso, ryby i jajko/nabiał
- **🎨 Paleta ikon (całe jedzenie)** — wybór ikonki produktu, dania i kategorii
  oferuje ~110 emoji jedzenia i napojów (owoce, warzywa, zboża i pieczywo,
  mięso, ryby i owoce morza, jajka i nabiał, gotowe dania, słodycze, orzechy,
  napoje) — wciąż można też wpisać dowolne emoji ręcznie. Rozwinięcie w
  `EMOJI_PALETTE` w `frontend/src/api.ts`
- **🔍 Wielki „+” (wyszukiwanie) obsługuje dania i produkty** — najpierw
  produkty (jak dotąd), pod nimi dania; fraza szuka po nazwach produktów,
  nazwach dań **i składnikach** dań („marchewka” znajdzie „kasza z
  marchewką”); tapnięcie wiersza loguje próbę (+1), strzałka „›” otwiera
  ustawienia dania, a przy braku trafienia można od razu dodać produkt albo
  złożyć nowe danie z wpisaną nazwą — a po zapisaniu nowego dania (z każdego
  wejścia do kompozytora) **od razu otwiera się arkusz oceny**, więc pierwsza
  próba zapisuje się tak samo jak przy produkcie, jednym tapnięciem
- **Historia prób** — kiedy, z jaką notatką i oceną
- **⏳ Zaległe (co dawno nie było na stole)** — osobny tryb sortowania listy:
  produkty nigdy niepróbowane w zwijanej sekcji na górze, a pod nią wszystkie
  już próbowane od **najdawniejszej ostatniej próby** (z podpisem „7 dni temu”),
  więc najwyżej stoją te, o których łatwo zapomnieć
- **🕒 Ostatnie** — dziennik **posiłków**, nie produktów: jedno zjedzone danie
  = jedna linia z nazwą („słoiczek dynia-marchewka-ziemniak + kasza manna”),
  oceną, godziną i notatką; pod nagłówkiem dnia widać, ile posiłków i produktów
  się w nim policzyło. Tapnięcie linii rozwija produkty (każdy otwiera swoją
  kartę), a dodatki „podane z” są wyróżnione pod nimi (🍯, bursztynowe tło,
  etykieta **dodatek**), z licznikiem przy wierszu. **✏️ Popraw posiłek** pozwala
  zmienić ocenę, notatkę, godzinę, **skład tego jednego posiłku**
  („zapomniałam o kaszce”) **i dodatki** („a tu jeszcze masło orzechowe”) —
  liczniki produktów poprawiają się razem z nim, przepis dania zostaje bez
  zmian. Starsze wpisy doładowują się „Pokaż starsze”
- **🕒 Data próby do ustawienia** — przy zapisie próby można cofnąć się w czasie
  („zjadł to wczoraj na kolację”), domyślnie *teraz*; kolejność historii i
  „ostatniej próby” liczy się po dacie zjedzenia, nie po dacie wpisania
- **✏️ Edycja produktu** — **nazwa**, kategoria, cel prób i notatki do zmiany w
  każdym momencie (kolidująca nazwa dostaje jasny komunikat „already on the
  list”); dania i tak mają swoją nazwę w ustawieniach dania
- **🗂️ Własne kategorie** — każdy maluch ma swój zestaw; kategorię można dodać
  wprost z formularza, zmienić jej nazwę albo usunąć (✏️ przy nagłówku grupy)
- **🍳 Produkt w kilku kategoriach** — np. jajko: *alergeny* + *nabiał*; w widoku
  „Kategorie” pokazuje się w każdej z nich, a pierwsza wybrana jest główną
  (od niej idzie emoji i kolejność na liście)
- **🎨 Ikonki** — każdy produkt ma swoją ikonkę (własna, inaczej dobrana po
  nazwie, inaczej ikonka kategorii); kategorie też mają ikonki, obie ustawia się
  z palety lub wpisując dowolne emoji
- **✏️ Edycja zapisanej próby** — ocena, notatka i data („wczoraj na kolację”)
  do poprawienia w historii prób; licznik i „ostatnia próba” przeliczają się same
- **🔔 Powiadomienia tylko o koncie i starcie diety** — Pushover odezwie się przy
  rejestracji nowego malucha i w checkpointach odliczania do startu rozszerzania;
  zapisywanie prób (+1, edycja) nie wysyła już nic — te same kamienie milowe
  (pierwsza próba, cel, „✓ OK”) widać od razu w aplikacji
- **PWA** — instalacja na ekran główny, offline shell
- **🔌 Tryb offline** — po pierwszym wejściu z internetem listy produktów, dań,
  kategorii, statystyki i historia siedzą w IndexedDB, więc aplikacja otwiera się
  i działa bez zasięgu. **Tapnięcia +1, oceny i poprawki prób zapisują się na
  telefonie** (trwała kolejka) i wysyłają się same, gdy wróci internet — także po
  zamknięciu aplikacji czy restarcie telefonu. Kolejka jest per konto i wysyła
  się w kolejności; każdy wpis ma klucz idempotencji, więc ponowna próba
  wysyłki po timeoucie nie policzy próby dwa razy. Stan widać w belce górnej:
  `📴 N` (brak sieci, N czeka), `☁️ N` (tapnij, żeby wysłać teraz), `⚠️ N`
  (serwer odrzucił wpis — szczegóły w dymku). Zmiany *definicji* (nowy produkt,
  danie, kategoria, zmiana celu) wymagają internetu — to plan, nie zdarzenie
- **🖥️ Układ responsywny** — na telefonie wszystko działa jak dotąd (dolna belka,
  ocena wysuwana od dołu); tablet i desktop dostają szerszy shell: karty produktów
  i dań w kilku kolumnach, nawigacja jako lewa belka, karta produktu/dania w dwóch
  kolumnach (licznik i ustawienia obok historii), a ocena jako okno na środku ekranu
- **Konta**: wielo-kontowe — pierwszy `krzysio` (hasło z `SEED_PASSWORD`), kolejne przez **samo-rejestrację w aplikacji** (odpowiednik flow z rybaspotting: Cloudflare Turnstile + data urodzenia malucha, powiadomienie Pushover przy rejestracji) albo przez `-new-user` na serwerze — każdy maluch ma własną listę produktów, próby i daty

## Szybki start (lokalnie)

```bash
cp .env.example .env        # uzupełnij DATABASE_URL (wspólny psql01.mikr.us)
cd backend && go run ./cmd/rozszerzify/     # API na :8081
cd frontend && npm install && npm run dev   # UI na :5173 (proxy /api → :8081)
```

Przy pierwszym uruchomieniu na pustej bazie serwer sam tworzy konto
`krzysio` (hasło: `SEED_PASSWORD` z `.env` — NIE commitować) oraz listę
startową ~35 produktów (wszystkie z `tries: 0`).

### Dodatkowe konto (kolejny maluch)

Daty (urodziny / start diety) są per-konto — w kolumnach `birth_date` /
`start_date` tabeli `rz_users`; jeśli są puste, brana jest wartość
`BIRTH_DATE` / `START_DATE` z `.env` (zachowanie starego, jednokontowego
setupu). Daty realnych dzieci trzymamy TYLKO na serwerze (w bazie) —
nigdy w repo.

Nowe konto można założyć na dwa sposoby:

1. **Z aplikacji** — link „Nowy maluch? Zarejestruj konto” na ekranie
   logowania. Formularz: login, hasło, data urodzenia malucha (i opcjonalnie
   start rozszerzania). Chroni to **Cloudflare Turnstile** (widget w formularzu,
   weryfikacja tokena w API; przy niebieskonfigurowanym Turnstile, np. w
   dev, rejestracja jest otwarta). O udanej rejestracji przychodzi
   powiadomienie **Pushover**.
2. **Binarką na serwerze** (nie rusza działającego serwera — sam tylko robi
   INSERT-y i kończy się):

```bash
ssh amy
cd /opt/rozszerzify && ./rozszerzify -new-user <login> -new-pass '<hasło>' \
  -new-birth <YYYY-MM-DD> -new-start <YYYY-MM-DD>
```

Konto dostaje własną pełną listę startową produktów (`tries: 0`), własny
licznik prób, ranking i statystyki (wiek + odliczanie liczone z jego dat).
Logowanie: ten sam co zwykle ekran — login + hasło (front zapamiętuje
ostatnio użyty login).

## Tryb offline

Aplikacja działa w dwóch warstwach:

1. **Service worker** (`vite-plugin-pwa`) trzyma tylko shell (JS/CSS/ikony) —
   dzięki temu PWA w ogóle się otwiera. API **nie** jest cache'owane przez SW:
   ślepy cache pokazywałby liczby bez tapnięć, które rodzic właśnie zrobił.
2. **Warstwa offline w aplikacji** (`frontend/src/offline/`):
   - `idb.ts` — key/value na IndexedDB (fallback: localStorage, potem pamięć —
     tryb prywatny nie może wywalić aplikacji),
   - `reads.ts` — każde GET idzie najpierw do sieci; gdy **żądanie nie dotarło**
     (timeout/brak sieci), serwowany jest ostatni snapshot dla tej ścieżki
     (klucz per konto, więc dwa maluchy na jednym telefonie się nie mieszają),
   - `overlay.ts` — na snapshot nakładane są zmiany z kolejki, więc po tapnięciu
     offline licznik rośnie od razu (dania rozwijane lokalnie na składniki),
   - `queue.ts` — trwała kolejka mutacji: kolejność, backoff, wznawianie po
     powrocie sieci/foregroundzie, `401` zatrzymuje wysyłkę, błąd walidacji
     (400/404/409) wyrzuca wpis z kolejki i pokazuje komunikat zamiast blokować
     resztę.

Co kolejkuje się offline: `+1` produktu, `+1` dania, poprawa i usunięcie
zapisanej próby (produktu i dania). Co wymaga internetu: dodanie/edycja/usunięcie
produktu, dania i kategorii, rejestracja i logowanie.

Idempotencja: każda mutacja z kolejki — a także jej pierwsza, bezpośrednia
próba, która mogła utknąć po stronie serwera — niesie nagłówek
`X-Idempotency-Key` (uuid, ten sam przy ponowieniu). Backend sprawdza klucz
przy `+1` (produkt i danie): zapisuje go w `rz_idempotency` w tej samej
transakcji co zmianę, więc powtórka dostaje **200 z aktualnym stanem**, a nie
drugą próbę. Klucze starsze niż 14 dni są czyszczone przy okazji. Poprawki i
usunięcia prób wysyłają ten nagłówek także, ale go nie potrzebują — `PUT` i
`DELETE` są same w sobie idempotentne (a `404` po powtórce znaczy „już zrobione”).

## Deploy na VPS

```bash
./scripts/build.sh    # backend linux/amd64 + frontend PWA
./scripts/deploy.sh   # scp na 'amy' (alias z ~/.ssh/config), systemd + nginx
```

Przygotowanie na VPS raz:
1. Utwórz `/opt/rozszerzify/.env` (wzór w `scripts/deploy.sh`) — sekrety są
   pisane bezpośrednio na serwerze, nigdy nie trafiają do repo.
2. Cloudflare Dashboard → **Zero Trust → Tunnels → public hostnames**:
   dodaj `rozszerzify.dom3k.pl` → typ HTTP → URL `localhost:80`
   (ten sam tunel co `ryby.dom3k.pl`, ruch idzie przez nginx, który
   rozróżnia po `server_name`).

Backend słucha na `127.0.0.1:8081` (8080 zajmuje rybaspotting).

## API

| Metoda | Ścieżka | Opis |
|---|---|---|
| POST | `/api/auth/login` | login + hasło → JWT (bezterminowy) |
| POST | `/api/auth/register` | rejestracja konta (Turnstile + `birth_date`/`start_date`) |
| GET | `/api/config` | publiczna konfiguracja (m.in. `turnstile_site_key`) |
| GET | `/api/foods` | lista produktów (z agregatami ocen, `emoji` i `categories[]`) |
| POST | `/api/foods` | dodaj produkt (`{name, emoji?, categories: [...], notes?, target?}`) |
| GET/PUT/DELETE | `/api/foods/{id}` | szczegóły / edycja (`emoji`, `categories`, `name`, `notes`, `target`) / usunięcie |
| GET | `/api/categories` | kategorie konta (z `food_count`, `emoji`, `sort_order`) |
| POST | `/api/categories` | nowa kategoria (`{name, emoji?}`) |
| PUT/DELETE | `/api/categories/{id}` | nazwa / ikonka / kolejność / usunięcie (produkty wracają do pozostałych kategorii, w skrajnym razie do `inne`) |
| POST | `/api/foods/{id}/try` | `{rating: 1–4, note?, tried_at?}` — zarejestruj próbę (`tried_at` = RFC3339, domyślnie teraz; nie z przyszłości); opcjonalny `X-Idempotency-Key` |
| POST | `/api/foods/{id}/untry` | cofnij ostatnią próbę (pomyłka) |
| GET | `/api/foods/{id}/log` | historia prób (każda próba ma `meal_log_id`/`meal_name`, gdy pochodzi z dania) |
| GET | `/api/log` | wspólny dziennik prób wszystkich produktów (`?limit=` 1–200, domyślnie 50; `?offset=`) — starszy widok, zostaje dla zgodności |
| GET | `/api/feed` | dziennik **posiłków** („Ostatnie”): jeden wiersz na zjedzone danie (z listą `products[]`, `extras[]` i `sub_meals[]`) albo na pojedynczy produkt (`kind`: `meal`/`food`); `extras` to produkty podane z daniem, niebędące jego składnikami; `?limit=` 1–200, domyślnie 50, `?offset=` |
| PUT | `/api/foods/{id}/log/{logId}` | popraw zapisaną próbę (`{rating?, note?, tried_at?}`; bez powiadomień) |
| GET | `/api/meals` | lista dań z pełnym składem (`items[]`, `sub_meals[]`) i agregatami ocen |
| POST | `/api/meals` | nowe danie (`{name, emoji?, notes?, target?, items: [food_id, …], sub_meals?: [meal_id, …]}`) |
| GET/PUT/DELETE | `/api/meals/{id}` | szczegóły / edycja (te same pola; `items` i/lub `sub_meals` zastępują skład) / usunięcie |
| POST | `/api/meals/{id}/try` | `{rating: 1–4, note?, tried_at?, extras?: [food_id…]}` — zjedzone danie: +1 dla dania, dań-składników i każdego (unikalnego) produktu; `extras` to produkty podane **z** daniem (np. masło orzechowe) — dostają próbę w tym samym zdarzeniu i są oznaczone `is_extra`, ale nie wchodzą do przepisu; opcjonalny `X-Idempotency-Key` |
| POST | `/api/meals/{id}/untry` | cofnij ostatnie samodzielne zjedzone danie (razem z próbami składników) |
| GET | `/api/meals/{id}/log` | historia zjedzonych dań (`parent_meal` przy próbie będącej częścią większego posiłku) |
| PUT/DELETE | `/api/meals/{id}/log/{logId}` | popraw / usuń zdarzenie dania (usunięcie odbija się na próbach produktów i dań-składników; próby-składniki trzeba usunąć razem z całym posiłkiem). `PUT` przyjmuje też `items: [food_id…]` i `extras: [food_id…]` — podmieniają **produkty zapisane w tym posiłku** oraz **dodatki podane z daniem** (dodane dostają +1, usunięte −1, zmiana strony ingredient↔dodatek zostawia próbę; licznik i „ostatnia próba” przeliczają się same); nie działa na próbach-składnikach większego posiłku |
| GET | `/api/ranking` | produkty wg średniej oceny |
| GET | `/api/stats` | liczniki: dzień od startu, produkty, cele |
| GET | `/api/weekly` | dashboard ostatnich 7 dni: per dzień liczniki `meat`/`fish`/`egg` i lista `grains` (nazwa + ile razy), plus sumy `totals`; dzień liczony po strefie `Europe/Warsaw` (fallback UTC) |