# Norload – kart, kjøreruter, trafikk og bilder

Sist oppdatert 15. desember 2026.

## Hva er koblet til nå

| Del | Tjeneste | Lisens / vilkår | Grenser |
|---|---|---|---|
| Grunnkart (vektor) | OpenFreeMap (tiles.openfreemap.org), data fra OpenStreetMap | Gratis, ingen nøkkel. ODbL. Kreditt «© OpenStreetMap-bidragsytere, OpenFreeMap» vises i kartet | Ingen SLA |
| Kartmotor | MapLibre GL JS 5.24.2, bakt inn i index.html | BSD-3 | ca. 1,06 MB / ca. 280 kB gzip |
| Satellitt | EOX Sentinel-2 cloudless **2016** | CC BY 4.0, kommersiell bruk med kreditt | Rimelig bruk. Nyere årganger krever betalt lisens |
| Terreng | Kartverket topo | CC BY 4.0, «© Kartverket» | Rimelig bruk |
| **Kjørerute (primær)** | **TomTom Routing API** med lastebilparametere (vekt, akseltrykk, lengde, bredde, høyde, maks fart) og **live trafikk**, via Edge Function `norload-route` | TomTom-vilkår. Nøkkelen ligger i Supabase Vault, aldri i appen. Kreditt «Rute og trafikk: TomTom» vises | Se kvoter under |
| Kjørerute (reserve 1) | FOSSGIS Valhalla (valhalla1.openstreetmap.de) | Gratis demotjeneste | **Bare testfase**: maks 1 forespørsel/sek, lavt volum |
| Kjørerute (reserve 2) | OSRM-demo | Demotjeneste | Ikke for produksjon |
| Kjørerute (siste reserve) | Appens eget veinett | – | Viser «Anslag uten veidata» |
| **Trafikkmeldinger** | **Statens vegvesen**, åpen WFS (DATEX II 3.1 SituationSimple, GeoJSON) – ingen innlogging | Norsk lisens for offentlige data (NLOD) | Hentes server-side, 5 min lager |
| Trafikkmeldinger | **TomTom Traffic Incident Details v5** | TomTom-vilkår | 30 min lager per område |

Alle ruter går gjennom én funksjon, `routeProvider()` i `patches/rute.client.js`. Rekkefølge: TomTom → Valhalla → OSRM → eget veinett.

## Slik er nøkkelen lagret

- TomTom-nøkkelen (app «Norload», ID 2c8e9a27-…) ligger **kryptert i Supabase Vault** (`vault.secrets`, navn `TOMTOM_API_KEY`) i prosjekt `jugvmoaiohzmjhdjkpbd`.
- Den leses bare av Edge Functions med service role, via `public.norload_get_secret()`. Funksjonen er sperret for `anon` og `authenticated` (testet: anonym kall gir «permission denied»). Tabellene `traffic_cache`, `api_budget` og `api_rate` har RLS på og ingen tilgang for anon.
- Nøkkelen står ikke i index.html, repoet, skjermbilder eller APK-en. Nettleseren snakker bare med `norload-route` og `norload-traffic`; TomTom-adressen står ikke i sikkerhetspolicyen.
- Bytte nøkkel (Supabase → SQL Editor): `select vault.update_secret((select id from vault.secrets where name='TOMTOM_API_KEY'), 'NY-NØKKEL');`
- Nøkkelen ble satt inn med et SQL-kall via Supabase-koblingen. Roter den gjerne i TomTom-dashboardet og bytt som over når alt er satt opp, siden kallet kan ligge i Supabase sine spørringslogger.

## Kvoter og vern mot misbruk

TomTom gratiskvoter per måned (docs.tomtom.com/pricing, lest 15.12.2026): Routing 20 000, Traffic Incident Details 2 500, Matrix 2 500, kartfliser 200 000. Evaluation-nøkler kan ha egne vilkår; sjekk i TomTom-dashboardet.

| Funksjon | Vern | Maks |
|---|---|---|
| `norload-route` | Bare Norloads opphav (github.io, localhost, capacitor), maks 40 nye ruter per time per IP, **450 nye ruter per døgn totalt** (ca. 13 500 i måneden), 10 min lager per rute, maks 1 300 km luftlinje, bare Norge | Under 20 000 |
| `norload-traffic` | 30 min lager per rutenett (1,5° × 0,9°, under TomToms grense på 10 000 km²), **60 TomTom-kall per døgn** (ca. 1 800 i måneden), 30 kall/time per IP, 240 forespørsler/time per IP totalt. Over budsjett: siste lagrede svar | Under 2 500 |

Går TomTom tom eller ned, bruker appen Valhalla/OSRM/eget veinett automatisk og prøver TomTom igjen etter 3 til 30 minutter.

## Trafikkmeldinger fra Statens vegvesen

- Kilde: åpen WFS `https://ogckart-sn1.atlas.vegvesen.no/datex_3_1/ows` (typeName `datex_3_1:SituationSimple`). Ingen innlogging eller DATEX-bruker trengs. Dokumentasjon: git.vegvesen.no/projects/DATEX2/repos/datex2-spesifications (WFS/WMS-dokumentet), lisens NLOD.
- Dataportalen (dataut.vegvesen.no) lenken til «Trafikkmeldinger» peker på DATEX-dokumentasjonen. Selve DATEX-serveren (pull med brukernavn og passord) krever bestilling, men WFS-en er åpen. Vi bruker WFS.
- Vilkår som følges: informasjon endres ikke og tekster oversettes ikke (norsk tekst vises ordrett, linjedeling skjer bare på tegnet |); koder fra DATEX (for eksempel `roadClosed`) vises med en fast kode-til-norsk-tabell i `norload-traffic`; **«Kilde: Statens vegvesen»** vises i hver melding (popup og liste) og i kartkreditten når meldinger vises.
- Vegvesen ber om at de som bruker WFS-en gir beskjed på e-post til **datex@vegvesen.no** (så de kan varsle om endringer). Det er ikke sendt ennå; send en kort melding fra Norload-adressen.
- Aktiv akkurat nå avgjøres av `activePeriods` (flere perioder per melding) eller start/slutt. Vei regnes som stengt bare ved `roadClosed` eller `closedPermanentlyForTheWinter` og bare når stengingen ikke er begrenset til bestemte kjøretøy («gjelder for …»). Korte stengninger og lysregulering vises, men ruter unngår dem ikke.

## Omkjøring

1. Ruten hentes (TomTom tar hensyn til live trafikk selv).
2. Ligger et stengt vegstrekk (Vegvesen eller TomTom) innen 200 m fra ruten, beregnes ruten på nytt med et unngå-område rundt strekket (TomTom `avoidAreas`, Valhalla `exclude_polygons`).
3. Kartet viser «Omkjøring: +X min» (ny tid minus tid gjennom stengingen). Uten stenging, men med kø: «Kø/forsinkelse: +X min» fra TomTom. Tiden vises som «inkl. trafikk».

## Edge Functions (Supabase, verify_jwt av)

| Funksjon | Hva | Kilde |
|---|---|---|
| `norload-route` | POST {a, b, cls, avoid}. TomTom-rute med trafikk | `supabase-extra/functions/norload-route` |
| `norload-traffic` | GET ?bbox=… Vegvesen + TomTom-meldinger | `supabase-extra/functions/norload-traffic` |
| `norload-media` | Profilbilder/logoer | `supabase-extra/functions/norload-media` |
| `norload-ai` | Hjelpesenteret | `support/supabase/functions/norload-ai/` |

## Profilbilder og logoer

- Supabase Storage, bucket `norload-media` (offentlig lesing, JPEG/PNG, maks 256 kB). Opplasting bare via `norload-media` (service role), 20 per time per IP og 300 per døgn.
- **Begrensning:** ingen ekte innlogging ennå, så hvem som helst med appen kan bytte bildet for et navn eller firma. Rettes når BankID/Vipps er på plass.

## Kjente begrensninger

- Kartet vises rett ovenfra. 3D-bygg fra zoom 15, men ruter og biler ligger i et flatt lag.
- Nærmeste bil og pris bruker ekte kjøreavstand når ruten er hentet; ellers eget veinett.
- Trafikkmeldinger hentes for utsnittet som vises (maks 4 TomTom-celler per forespørsel). Er kartet zoomet langt ut med en rute, vises bare meldinger innen 2 km fra ruten.
- Org.nr. for Norload og transportørene er plassholdere og vises ikke på kvitteringer.
