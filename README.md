# Stockroom

Shared inventory app for iPhone: sign-in with roles, activity log, signed material checkouts by crew and job/PO, and monthly usage reports. Works offline and syncs when back online.

**Install:** open https://dawnofage.github.io/Stockroom/ in Safari, tap Share, then Add to Home Screen.

## How it's built
- Static web app hosted on GitHub Pages (`index.html`, `app.js`).
- Data and sign-in: Google Firebase (Authentication + Cloud Firestore, free Spark plan). Project settings go in `config.js`.
- Access rules: `firestore.rules` (paste into Firebase console > Firestore > Rules).
- Bundled libraries in `vendor/`: Firebase JS SDK 13.3.0, html5-qrcode 2.3.8 (barcode scanning).
- Product lookup for new barcodes: UPCitemdb free tier (100 lookups/day).

When you change any file, bump `VERSION` in `sw.js` so installed copies pick up the update.
