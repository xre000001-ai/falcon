# Falcon

Nuvio plugin pack — multi-source movies & series with multi-audio and subtitles, resolved fully on-device.

**Install (Nuvio → Settings → Plugins → Add repository):**
```
https://xre000001-ai.github.io/falcon/plugin/v3/manifest.json
```
(Some builds also accept the repo URL: `https://xre000001-ai.github.io/falcon/plugin/v3`)

- Config page: **https://xre000001-ai.github.io/falcon/** (dark premium, source selection)
- Filter sources: `…/manifest.json?sources=<id1>,<id2>` — static in the manifest, all scrapers stay on; toggle them off inside Nuvio
- Provider updates: scraper `version` bump → Nuvio re-checks every 6 hours (or manual refresh)

**Structure (Nuvio plugin-pack standard):**
```
docs/
├─ index.html                    ← config page (location.origin — works on any host)
├─ logo-falcon.png
└─ plugin/v3/
   ├─ manifest.json              ← {name, version, scrapers:[{id, filename, supportedTypes, formats, logo, settings}]}
   └─ providers/
      └─ <source>.js             ← getStreams(tmdbId, mediaType, season, episode) — on-device QuickJS
```
server.js (root) = optional self-hoster (BeamUp / your own box) — not needed for Nuvio; the static bundle above is the complete plugin.

Deploy: GitHub Pages (main → /docs). Repo public (free-plan Pages; Nuvio fetches without auth).
