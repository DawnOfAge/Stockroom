# Stockroom

Shared inventory app for iPhone: sign-in with roles, activity log, signed material checkouts by crew and job/PO, and monthly usage reports. Works offline and syncs when back online.

**Install:** open https://dawnofage.github.io/Stockroom/ in Safari, tap Share, then Add to Home Screen.

## How it's built
- Static web app hosted on GitHub Pages (`index.html`, `app.js`).
- Data and sign-in: Google Firebase (Authentication + Cloud Firestore, free Spark plan). Project settings go in `config.js`.
- Access rules: `firestore.rules` (paste into Firebase console > Firestore > Rules).
- Bundled libraries in `vendor/`: Firebase JS SDK 13.3.0, html5-qrcode 2.3.8 (barcode scanning).
- Product lookup for new barcodes: UPCitemdb free tier (100 lookups/day).

## Publishing an update
Change the version number in three places so installed copies offer the update:
1. `version.json`: `version`, `date`, and a short list of `notes` (shown on the update screen).
2. `app.js`: `APP_VERSION` and `APP_DATE`.
3. `sw.js`: `VERSION` (e.g. `stockroom-v16`).

People see an "Update available" bar, or can use My account > Check for updates.
