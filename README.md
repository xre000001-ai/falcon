# Falcon

Nuvio plugin pack — Netflix, Disney+ (Hotstar) & Prime Video sources with multi-audio and subtitles, resolved fully on-device.

**Install (Nuvio → Settings → Plugins → Add repository):**
```
https://xre000001-ai.github.io/falcon/plugin/v3/manifest.json
```
(কিছু-বিল্ডে-রিপো-URL-নেয়: `https://xre000001-ai.github.io/falcon/plugin/v3`)

- Config page: **https://xre000001-ai.github.io/falcon/** (dark premium, source selection)
- Filter sources: `…/manifest.json?sources=netflix,prime` — ম্যানিফেস্টে-static, সব-৩-স্ক্র্যাপার-চালু-থাকে; Nuvio-তে-toggle-করে-বন্ধ-করো
- Provider updates: scraper `version` bump → Nuvio ৬ঘণ্টা-রি-চেক/ম্যানুয়াল-রিফ্রেশ

**Structure (Nuvio plugin-pack standard):**
```
docs/
├─ index.html                    ← config page (location.origin — যেকোনো-হোস্টে-চলে)
├─ logo-falcon.png
└─ plugin/v3/
   ├─ manifest.json              ← {name, version, scrapers:[{id, filename, supportedTypes, formats, logo, settings}]}
   └─ providers/
      ├─ netflix.js              ← getStreams(tmdbId, mediaType, season, episode) — on-device QuickJS
      ├─ hotstar.js
      └─ prime.js
```
server.js (root) = ঐচ্ছিক-নিজস্ব-hoster (BeamUp/দেশি-সার্ভারে) — Nuvio-র-জন্য-দরকার-নেই; উপরের-static-ই-সম্পূর্ণ-প্লাগইন।

Deploy: GitHub Pages (main → /docs)। Repo-public (free-plan Pages; Nuvio-অথ-ছাড়া-ফেচ)।
