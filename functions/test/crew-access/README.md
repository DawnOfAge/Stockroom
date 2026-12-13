# Crew access tests (rules v129; v128 is the rollout step 1)

Synthetic records only (two crews, `cx1` and `cx2`), project `demo-stockroom`. Never point these at the live project.

```
cd functions && npm ci
# terminal 1 (from the repo root): auth + firestore + functions emulators
npx firebase-tools emulators:start --only auth,firestore,functions --project demo-stockroom
# terminal 2
cd functions/test/crew-access
node rules.test.js      # loads ../../../firestore.rules, seeds, runs the real backfill script, checks every role
node triggers.test.js   # writes assignments and schedule days, waits for asgSummarySync / schedSummarySync
```

The Functions emulator needs dummy values for the server's secrets in `functions/.secret.local` (it's git-ignored), e.g.
`ONESTEPGPS_KEY=x`, `JOBBER_CLIENT_ID=x`, `JOBBER_CLIENT_SECRET=x`, `ANTHROPIC_API_KEY=x`.
Other ports: set `FIRESTORE_EMULATOR_HOST` and `AUTH_HOST` (host:port). `RULES_FILE=<path>` tests another rules file. Note: while the repo holds the step-1 rules (v128), run with `RULES_FILE=<the v129 file>` to check the final rules; on v128 the 22 "old access" checks fail on purpose. Each script exits 0 when every check passes.
