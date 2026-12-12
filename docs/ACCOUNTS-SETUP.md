# Konta i synchronizacja rysunków — instrukcja wdrożenia

Ten przewodnik jest dla operatora (Mateusza). Kod jest już w repozytorium.
**Nic z poniższych kroków nie zostało wykonane z tej maszyny:** nie tworzono
aplikacji OAuth, nie logowano się do Cloudflare (`wrangler login`) i nie
wdrożono Workera. Sekrety nigdy nie trafiają do Gita.

Bez tego wdrożenia aplikacja działa jak dotychczas: rysunki zostają w
`localStorage` tej przeglądarki. Przycisk **Zaloguj** w prawym górnym rogu (oraz **Account** w Ustawieniach) pokazuje
formularz, a próba logowania kończy się komunikatem, że konta nie są jeszcze
dostępne (Worker bez D1/KV albo stary Worker bez ścieżek `/auth` i `/sync`).

## Co powstanie

- Konta: GitHub, Google oraz e-mail + hasło.
- Hasła są liczone w Workerze przez **PBKDF2-SHA-256** (600 000 iteracji,
  losowa sól, WebCrypto). Starsze skróty (100 000) są podnoszone przy następnym
  udanym logowaniu, bez proszenia użytkownika o nowe hasło. Jawne hasło nie jest zapisywane.
- Sesja to losowy token w ciasteczku **HttpOnly** (`opencharts_session`).
  Na `swapwick.com` ciasteczko jest pierwszej strony: `Secure` + `SameSite=Lax`.
  Na hoście `workers.dev` zostaje `Secure` + `SameSite=None` + `Partitioned`,
  dopóki trasa `/api` nie działa. Token siedzi w KV (TTL 30 dni) i nie wraca
  do JavaScriptu, gdy żądanie przyszło na `swapwick.com`.
- Prywatne dane konta (klucze `opencharts:…`, w tym rysunki) są w KV pod
  `data:<userId>`. Użytkownik B nie może odczytać danych użytkownika A —
  potwierdzają to testy `npm run worker:test`.
- Istniejący proxy DEX zostaje bez zmian; ścieżki `/auth` i `/sync`
  dochodzą do tego samego Workera `opencharts-proxy`.

## 1. Zaloguj się do Cloudflare

Na swojej maszynie, w katalogu repozytorium:

```bash
npx wrangler login
```

## 2. Utwórz D1 i KV, wklej identyfikatory

```bash
cd worker
npx wrangler d1 create opencharts-accounts
npx wrangler kv namespace create ACCOUNTS
```

Wrangler wypisze `database_id` oraz `id` przestrzeni KV. Nie wklejaj ich do
`worker/wrangler.toml`. Przy deployu ustaw zmienne środowiskowe
`OPENCHARTS_D1_ID` i `OPENCHARTS_KV_ID` (skrypt `npm run worker:deploy` wstawia
je do pliku, którego git nie śledzi). Nie commituj `account_id` ani sekretów.

Zastosuj migrację schematu użytkowników (lokalnie do testów i na koncie
Cloudflare):

```bash
npx wrangler d1 migrations apply opencharts-accounts --local
npx wrangler d1 migrations apply opencharts-accounts --remote
```

Migracja jest w `worker/migrations/0001_users.sql`.

## 3. Zarejestruj aplikację OAuth GitHub

1. GitHub → Settings → Developer settings → OAuth Apps → New OAuth App.
2. Application name: `Swapwick`.
3. Homepage URL: `https://swapwick.com/`
4. Authorization callback URL, dokładnie, bez ukośnika na końcu:
   `https://opencharts-proxy.opencharts.workers.dev/auth/github/callback`
   Klasyczna aplikacja OAuth GitHub ma jeden callback. Inny adres (na przykład
   `https://swapwick.com/…`) kończy się błędem `redirect_uri_mismatch`.
5. **Client ID** wklej do `[vars]` jako `GITHUB_CLIENT_ID` (to nie jest sekret;
   w repozytorium jest już identyfikator obecnej aplikacji). **Client Secret**
   tylko przez `wrangler secret put GITHUB_CLIENT_SECRET`, nigdy do Gita.

Podgląd lokalny (`http://127.0.0.1:8787/auth/github/callback`) wymaga drugiej
aplikacji OAuth. Nie dopisuj go do aplikacji produkcyjnej, bo zastąpi callback
używany przez swapwick.com.

Aplikacja Android (TWA w `twa/`) nie ma własnego klienta GitHub. Otwiera stronę
`https://swapwick.com/` i wraca pod ten sam adres. Callback zostaje na Workerze.

## 4. Zarejestruj klienta OAuth Google

1. Google Cloud Console → APIs & Services → Credentials → Create credentials
   → OAuth client ID → typ **Web application**.
2. Authorized JavaScript origins:
   - `https://swapwick.com`
   - `https://sellthenews.github.io`
   - `https://opencharts-proxy.opencharts.workers.dev`
3. Authorized redirect URIs:
   - `https://opencharts-proxy.opencharts.workers.dev/auth/google/callback`
4. Zapisz Client ID w `[vars]` jako `GOOGLE_CLIENT_ID`. Client Secret wyłącznie
   przez `wrangler secret put`.

Ekran zgody OAuth (Consent screen) musi zawierać zakresy `email` i `profile`
(oraz `openid`). Adres polityki prywatności, którego wymaga Google przy publikacji
ekranu zgody, to https://swapwick.com/privacy.html

## 5. Ustaw sekrety (nigdy w repozytorium)

```bash
cd worker
npx wrangler secret put SESSION_SECRET
# wklej długi losowy ciąg, np. wynik: openssl rand -hex 32

npx wrangler secret put GITHUB_CLIENT_SECRET
npx wrangler secret put GOOGLE_CLIENT_SECRET
```

`SESSION_SECRET` jest zarezerwowany na przyszłe podpisanie sesji; obecna sesja
opiera się na losowym tokenie w KV. i tak warto go ustawić.

W `wrangler.toml` w `[vars]` ustaw też (to nie są sekrety):

```toml
[vars]
GITHUB_CLIENT_ID = "…"
GOOGLE_CLIENT_ID = "…"
APP_ORIGIN = "https://swapwick.com/"
```

## 6. Wdróż Workera

```bash
export OPENCHARTS_D1_ID="…"    # database_id z panelu D1, baza opencharts-accounts
export OPENCHARTS_KV_ID="…"    # id namespace KV podpiętego jako ACCOUNTS
npm run worker:deploy
```

Nie uruchamiaj `npx wrangler deploy` wprost na `worker/wrangler.toml`: identyfikatory
są tam znacznikami `$OPENCHARTS_D1_ID` i `$OPENCHARTS_KV_ID`, a wdrożenie bez
podstawienia zostałoby odrzucone. Wartości są w panelu Cloudflare i w historii
gita sprzed tej zmiany. Nie commituj ich z powrotem.

Nazwa skryptu ma pozostać `opencharts-proxy`. Publiczny URL bez zmian:
`https://opencharts-proxy.opencharts.workers.dev`. Callback GitHub i Google
zostaje na tym hoście. Frontend na `swapwick.com` woła `/api`, gdy ta trasa
odpowiada JSON-em; do tego czasu zostaje przy `workers.dev`.

Sprawdzenie:

```bash
curl -sS https://opencharts-proxy.opencharts.workers.dev/auth/me
# oczekiwane bez ciasteczka: 401 {"error":"Not signed in"}
# jeśli nadal 404 albo 503, wdrożenie albo bindowania nie doszły.
```

Testy bez konta Cloudflare (z pamięciowym D1/KV):

```bash
npm run worker:test
```

## 7. Zachowanie aplikacji po wdrożeniu

- Strona główna zostaje publiczna. Wykres otwiera się dopiero po zalogowaniu,
  gdy `GET /auth/me` odpowiada `401` (konta są wdrożone, brak ciasteczka) albo
  `200` z użytkownikiem. Gdy Worker zwraca `503` albo `404`, albo przeglądarka
  nie może go dosięgnąć, wykres zostaje otwarty jak dotychczas — nikt nie utyka
  na zepsutym logowaniu.
- `GET /auth/count` zwraca wyłącznie `{ "n": <liczba wierszy users> }`, bez
  e-maili i bez identyfikatorów. Strona pokazuje tę liczbę obok licznika
  odwiedzin. Dopóki ta ścieżka nie jest wdrożona (dziś produkcja odpowiada
  `405`), liczba kont jest ukryta. Nie trzeba nowego sekretu ani nowej bazy:
  wystarczy ponowne `npm run worker:deploy` z tymi samymi `OPENCHARTS_D1_ID`
  i `OPENCHARTS_KV_ID`.
- Bez logowania rysunki zostają w tej przeglądarce. Po zalogowaniu synchronizacja
  działa tak jak niżej.
- Po rejestracji / logowaniu: jeśli konto nie ma jeszcze chmury, wysyłany jest
  lokalny stan; jeśli chmura ma dane, są scalane z przeglądarką (klucze
  `opencharts:…`, z wyjątkiem `opencharts:stocks-proxy`) i strona odświeża się.
- **Sync now** ponawia to scalenie. Wylogowanie nie kasuje lokalnych rysunków.
- Przyciski GitHub / Google są zwykłymi linkami w tej samej karcie. Po zgodzie
  GitHub wraca na callback Workera (`workers.dev`), a Worker odsyła przeglądarkę
  tylko na adres z białej listy (`https://swapwick.com/`, `https://www.swapwick.com/`
  albo `https://sellthenews.github.io/opencharts/`), nawet gdy `APP_ORIGIN` jest puste
  albo ustawione na inny host. W adresie jest jednorazowy kod
  `#account=code&c=…`. Strona wymienia go w `POST /auth/exchange`.
  Gdy API jest na `swapwick.com/api`, odpowiedź ustawia ciasteczko pierwszej strony
  i **nie** oddaje tokenu do JavaScriptu. Gdy strona nadal woła `workers.dev`
  i przeglądarka odrzuci ciasteczko, token z tej odpowiedzi trafia tylko do
  `sessionStorage` (klucz `swapwick-session`). Stary zapis w `localStorage` jest usuwany.
- Powrót OAuth nigdy nie używa dowolnego nagłówka `Origin`.

## 8. Ta sama domena i nagłówki strony

Dwie osobne rzeczy w Cloudflare. Żadna nie wymaga zmiany callbacku GitHub/Google.

### A. API pod `https://swapwick.com/api` (wystarczy do ciasteczka pierwszej strony)

1. Domena `swapwick.com` musi być strefą w Cloudflare (serwerów nazw nie da się
   zastąpić samą regułą na GitHub Pages).
2. DNS: rekord, który dziś wskazuje GitHub Pages, zostaw. Dopóki nie włączasz
   punktu B, nie przekierowuj całego hosta na Workera.
3. Workers → `opencharts-proxy` → Settings → Domains & Routes → Add route:
   - `swapwick.com/api*`
   - `www.swapwick.com/api*`
   Obie na skrypt `opencharts-proxy`. Gwiazdka jest potrzebna, bo ścieżki to
   `/api/auth/…`, `/api/sync`, `/api/dex/…`.
4. Wdróż Workera (`npm run worker:deploy`) **zanim** zapiszesz trasy, inaczej
   `/api` odpowie starą wersją. Po wdrożeniu strona sama wykrywa JSON z
   `/api/auth/me` i przełącza się z `workers.dev`. Do tego momentu zostaje przy
   starym hoście, więc wykres nie gaśnie.
5. Sprawdzenie: `curl -sSI https://swapwick.com/api/auth/me` ma być JSON
   (`401` bez ciasteczka) z `x-content-type-options: nosniff` i
   `content-security-policy` zawierającym `frame-ancestors 'none'`.

### B. Nagłówki HTML (CSP, zakaz ramek)

GitHub Pages nie ustawia własnych nagłówków, a `frame-ancestors` w tagu `<meta>`
przeglądarki ignorują. Dwa równoważne sposoby:

**Transform Rules** (HTML zostaje na GitHub Pages; strefa musi być proxy'owana
pomarańczową chmurką, inaczej reguła nie działa):

Rules → Transform Rules → Modify Response Header, dla hosta `swapwick.com` i `www`:

| Nagłówek | Wartość |
| --- | --- |
| `X-Frame-Options` | `DENY` |
| `X-Content-Type-Options` | `nosniff` |
| `Referrer-Policy` | `strict-origin-when-cross-origin` |
| `Content-Security-Policy` | wartość `PAGE_CSP` w `worker/security.ts` |

**Albo Worker przed stroną.** Ustaw zmienną `PAGES_ORIGIN` na
`https://sellthenews.github.io/opencharts` (bez ukośnika na końcu; nie na
`swapwick.com`, bo to pętla) i dodaj trasy `swapwick.com/*` oraz
`www.swapwick.com/*` na ten sam Worker. Ścieżki `/api*` obsługuje Worker,
reszta jest pobierana z GitHub Pages i dostaje te same nagłówki, w tym
`frame-ancestors 'none'`. Nie dodawaj trasy `/*`, dopóki `PAGES_ORIGIN` nie jest
ustawione: bez niej Worker odpowiada `404` na HTML.

Callback OAuth zostaje `https://opencharts-proxy.opencharts.workers.dev/auth/github/callback`
(i analogicznie Google). Nie dopisuj `https://swapwick.com/api/auth/…`, dopóki
świadomie nie ustawisz `OAUTH_CALLBACK_ORIGIN`.

## 9. Notatki ze strony głównej (`POST /feedback`)

Formularz na stronie głównej działa bez logowania. Zapis to jeden wiersz w D1
(`feedback`: kategoria, treść, opcjonalny kontakt). Adres IP nie jest
zapisywany. KV trzyma tylko licznik, 5 notatek na godzinę z jednego IP.
Pole `website` jest pułapką: wypełnione znika bez zapisu.

Przy pierwszym `POST` Worker sam wykonuje `CREATE TABLE IF NOT EXISTS`.
Migrację i tak trzeba zastosować, a Workera wdrożyć tymi samymi
identyfikatorami co dotychczas. Nowego sekretu ani nowej bazy nie ma.

```bash
cd worker
npx wrangler d1 migrations apply opencharts-accounts --remote
cd ..
export OPENCHARTS_D1_ID="…"
export OPENCHARTS_KV_ID="…"
npm run worker:deploy
```

Sprawdzenie (oczekiwane `400`, bo treść jest za krótka, a nie `404` ani `503`):

```bash
curl -sS -X POST https://opencharts-proxy.opencharts.workers.dev/feedback \
  -H 'content-type: application/json' \
  -d '{"message":"hi"}'
```

## Czego nie robić

- Nie wklejaj sekretów, haseł ani `account_id` do repozytorium.
- Nie udostępniaj otwartego proxy: `/auth` i `/sync` wymagają sesji albo
  poprawnych danych logowania; metody ledgerów DEX nadal są na białej liście.
