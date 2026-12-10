# QuickBooks sync for receipts (turned off)

Receipts work without QuickBooks: crews send them, the materials go on the truck, the cost goes on
the job, and admins review them in Admin Tools › Receipts. Each receipt keeps a QuickBooks status
(`Not synced`) so everything sent before the switch-on can be synced afterwards.

## To turn it on later

1. **Intuit Developer account**: create an app at developer.intuit.com (QuickBooks Online
   Accounting scope). Note the Client ID and Client Secret. Set its redirect URL to
   `https://northamerica-northeast1-stockroom-743b4.cloudfunctions.net/quickbooksApi/callback`.
2. **Secrets** (typed into hidden prompts in Google Cloud Shell, never pasted anywhere else):
   `firebase functions:secrets:set QB_CLIENT_ID` and `firebase functions:secrets:set QB_CLIENT_SECRET`.
3. **Build the switch-on** (a developer task; the plan is at the top of `quickbooks.js`):
   - a `quickbooksApi` function with connect / callback / status, copying the Jobber connect flow
     in `jobber.js` (tokens server-only in `wfQbAuth/token`);
   - an Admin Tools › QuickBooks screen: connect, pick the expense account, map payment methods
     (company Visa, debit, cash) to QuickBooks accounts, map store names to QuickBooks vendors;
   - a "Sync to QuickBooks" button on an approved receipt, plus "Sync all approved";
   - Firestore rules for `wfQbAuth` (server only) and `wfQbMeta` (admin only).
4. Test it on Intuit's **sandbox company** before connecting the real books.
5. Set `ENABLED: true` in `quickbooks.js` and deploy with `firebase deploy --only functions`.

What it sends per receipt: one **Purchase** (expense) with the store as vendor, the date, one line
per item with its amount, the job number in the memo (and the job's QuickBooks customer if mapped),
and the receipt picture attached. No pay or employee data is sent.
