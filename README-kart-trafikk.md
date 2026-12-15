# Norload – kart, kjøreruter, trafikk og bilder

Sist oppdatert 15. desember 2026.

## Hva appen bruker nå

| Del | Tjeneste | Lisens / vilkår | Grenser |
|---|---|---|---|
| Grunnkart (vektor) | OpenFreeMap (tiles.openfreemap.org), data fra OpenStreetMap | Gratis, ingen nøkkel. Data: ODbL. Kildehenvisning «© OpenStreetMap-bidragsytere, OpenFreeMap» vises i kartet | Ingen SLA (leveres «som det er») |
| Kartmotor | MapLibre GL JS 5.24.2, bakt inn i index.html (ingen CDN) | BSD-3 | ca. 1,06 MB ukomprimert / ca. 280 kB gzip |
| Satellitt | EOX Sentinel-2 cloudless **2016** (tiles.maps.eox.at) | CC BY 4.0, kommersiell bruk tillatt med kildehenvisning | Rimelig bruk, ingen SLA. Nyere årganger (2018+) krever betalt lisens |
| Terreng | Kartverket topo (cache.kartverket.no) | CC BY 4.0, «© Kartverket» | Rimelig bruk |
| Kjørerute | FOSSGIS Valhalla (valhalla1.openstreetmap.de), lastebilprofil med høyde/bredde/lengde/vekt per bilklasse | Gratis demotjeneste | **Bare testfase**: maks 1 forespørsel/sek, lavt volum, ikke tillatt for nettsteder med mye trafikk, kommersiell bruk bare hvis det ikke er en vesentlig del av tjenesten |
| Reserve-rute | OSRM-demo (router.project-osrm.org), bilprofil | Demotjeneste | Ikke for produksjon |
| Siste reserve | Appens eget veinett | – | Viser «Anslag uten veidata» |

Appen henter bare ruter som vises i et kart (bestilling, sending som spores, sjåførens neste etappe), én i sekundet, maks 80 per økt, og lagrer dem 7 dager på enheten. Alt er samlet i én funksjon, `routeProvider()` i `patches/rute.client.js`. Den byttes til en betalt leverandør via en Edge Function når dere går i drift.

**Før lansering må kjøreruten flyttes fra FOSSGIS til en betalt eller egen tjeneste** (TomTom/HERE med trafikk, eller egen Valhalla-server).

## 1. Trafikkmeldinger fra Statens vegvesen (DATEX II), gratis

Dette gir stengte veier, veiarbeid, ferjeavvik og fjelloverganger. Stengte punkter sendes som «unngå»-områder til ruteberegningen, og kartet viser «Omkjøring: +X min».

1. Gå til https://www.vegvesen.no/fag/teknologi/apne-data/et-utvalg-apne-data/hva-er-datex/bestille-tilgang-til-datex/
2. Fyll ut bestillingsskjemaet (navn, firma, e-post, hva dataene skal brukes til, for eksempel «Ruteplanlegging og varsling for godstransport i appen Norload»).
3. Du får brukernavn og passord på e-post. De er personlige og skal ikke deles.
4. Legg dem inn i Supabase: Project `jugvmoaiohzmjhdjkpbd` → Edge Functions → Secrets (eller `supabase secrets set`):
   - `DATEX_USER` = brukernavnet
   - `DATEX_PASS` = passordet
5. Ferdig. Funksjonen `norload-traffic` slår seg på av seg selv (lager i 5 min). Uten secrets svarer den `{"enabled": false}` og appen virker som før.

## 2. Trafikk fra TomTom (gratisnøkkel)

1. Lag konto på https://developer.tomtom.com (ingen kredittkort for gratiskvoten).
2. Dashboard → Keys → lag en nøkkel med Traffic API og Routing API.
3. Legg inn i Supabase Secrets:
   - `TRAFFIC_PROVIDER` = `tomtom`
   - `TRAFFIC_API_KEY` = nøkkelen
4. Gratiskvoter per måned (docs.tomtom.com/pricing, lest 15.12.2026): Traffic Incident Details 2 500, Routing med trafikk 20 000, Matrix 2 500, kartfliser 200 000. Funksjonen lagrer hendelser i 30 min når TomTom er på, for å holde seg under 2 500.

## 3. Trafikk fra HERE (alternativ)

1. Lag konto på https://platform.here.com (Base Plan).
2. Access Manager → Apps → lag en app → API Keys → lag en nøkkel.
3. Supabase Secrets: `TRAFFIC_PROVIDER` = `here`, `TRAFFIC_API_KEY` = nøkkelen.
4. Prisene for HERE kunne ikke leses automatisk. Sjekk gratiskvoten på https://www.here.com/get-started/pricing før du tar den i bruk.

## Edge Functions (Supabase, verify_jwt av)

| Funksjon | Hva | Kilde |
|---|---|---|
| `norload-traffic` | GET. Svarer `{enabled, sources, incidents:[{id,lat,lon,type,closed,text,src}]}` | `supabase-extra/functions/norload-traffic/index.ts` |
| `norload-media` | GET: liste over bilder. POST: last opp eller slett profilbilde/logo | `supabase-extra/functions/norload-media/index.ts` |
| `norload-ai` | Hjelpesenteret (uendret, ny FAQ) | `support/supabase/functions/norload-ai/` |

## Profilbilder og logoer

- Bilder lagres i Supabase Storage, bucket `norload-media`. Den er offentlig lesbar, tar bare JPEG/PNG og maks 256 kB per fil (funksjonen godtar maks 200 kB).
- Opplasting går bare via `norload-media`, som bruker service role. Grenser: Norloads egne adresser, 20 opplastinger per time per IP og 300 per døgn totalt. Tabellene `media_index` og `media_log` har RLS på og ingen tilgang for anon.
- **Begrensning:** appen har ingen ekte innlogging ennå, så hvem som helst med appen kan bytte bildet for et navn eller firma. Dette rettes når BankID/Vipps er på plass (eierskap per bruker).
- Uten nett vises den lokale kopien på enheten.

## Kjente begrensninger

- Kartet vises rett ovenfra (ingen tilt). 3D-bygg er med fra zoom 15, men vises ovenfra fordi ruter og biler tegnes i et flatt lag over.
- Nærmeste bil og pris bruker ekte kjøreavstand når ruten er hentet. Før det, og for biler som ikke vises i kart, brukes appens eget veinett.
- Org.nr. for Norload og transportørene er plassholdere og vises ikke på kvitteringer eller transportørkort.
