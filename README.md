# userscripts

Tampermonkey userscripts for [@Smile953](https://github.com/Smile953).

To install a script, open its raw URL in a browser with Tampermonkey installed. After that, Tampermonkey will check this repository for updates.

| Script | Version | Install |
| --- | --- | --- |
| [Grok Imagine Auto-Confirm Delete](grok-imagine-auto-confirm-delete.user.js) | 1.7 | [raw](https://raw.githubusercontent.com/Smile953/userscripts/main/grok-imagine-auto-confirm-delete.user.js) |
| [Grok Imagine Thumbnails Scroll](grok-imagine-thumbnail-scroll.user.js) | 1.0 | [raw](https://raw.githubusercontent.com/Smile953/userscripts/main/grok-imagine-thumbnail-scroll.user.js) |
| [FetLife Image Saver](fetlife-image-saver.user.js) | 1.4 | [raw](https://raw.githubusercontent.com/Smile953/userscripts/main/fetlife-image-saver.user.js) |
| [X Video Downloader](x-video-downloader.user.js) | 1.2 | [raw](https://raw.githubusercontent.com/Smile953/userscripts/main/x-video-downloader.user.js) |
| [Autotask Ticket Due Time 17:30](autotask-due-time.user.js) | 1.5 | [raw](https://raw.githubusercontent.com/Smile953/userscripts/main/autotask-due-time.user.js) |
| [InterConnect Datastore GB + Free %](interconnect-datastore.user.js) | 1.4 | [raw](https://raw.githubusercontent.com/Smile953/userscripts/main/interconnect-datastore.user.js) |
| [0. ICS Exporter (Firefly)](ics-exporter-firefly.user.js) | 1.0 | [raw](https://raw.githubusercontent.com/Smile953/userscripts/main/ics-exporter-firefly.user.js) |


## ICS Exporter (Firefly)

Fork of [ICS-Exporter](https://github.com/IeuanK/ICS-Exporter) v0.12 by IeuanK / Oon, licensed under GPL-3.0.

This copy updates from this repository (no foreign `@updateURL`), and it does not load jQuery. Besides the original CSV download (periods, year/all bulk, custom date range, optional skip of reserved transactions), each row has a **Naar Firefly** button.

That button builds the CSV with reserved transactions always skipped (`typeOfTransaction` `A` and `batchSequenceNr` `-1`) and POSTs it to the Firefly III Data Importer `/autoupload` endpoint. Settings live only in Tampermonkey storage, via these menu commands:

- **Firefly host** — default `https://f3-di-abn.inc-gamers.com`
- **Autoupload secret** — prompted and stored locally; it is not in the script
- **Import config JSON** — paste your Data Importer config (version 3). The button asks for it if it is missing.

A starter config is in [ics-firefly-import-config.example.json](ics-firefly-import-config.example.json). `default_account` is `5`, the id of the **Creditcard** asset account. The date format is `Y-m-d`, the delimiter is comma, and the file has headers. Column `roles` (and any account/payee mapping) are still a TODO until a real CSV header row is mapped.
