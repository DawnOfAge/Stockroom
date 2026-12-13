# Job Scheduling sync tests (rules v126)

Synthetic records only, project `demo-stockroom`, against a fake Jobber. Never point these at the live project or real Jobber.

```
# terminal 1 (repo root): auth + firestore + functions emulators, with functions/.env.local containing
#   JOBBER_BASE=http://127.0.0.1:8791/jb
# and functions/.secret.local containing JOBBER_CLIENT_ID=jb-id, JOBBER_CLIENT_SECRET=jb-secret (plus dummy values for the others)
npx firebase-tools emulators:start --only auth,firestore,functions --project demo-stockroom
# terminal 2
cd functions/test/scheduler
node fake-jobber.js            # restart it before each run (its tokens rotate)
# terminal 3
node sync.test.js              # needs test users andre (admin), jose (field manager), mike (foreman, crewA), sam (restocker),
                               # luis (labourer) and xdisp (dispatcher, xdisp@crewtest.local), all with password pass123
```

It checks: who can refresh, Jobber wins over hand entries (and keeps them in a flag), double bookings, hand entries not in
Jobber, multi-day and all-day visits, weekends, the 2-weeks-back / 6-weeks-ahead window, nothing rewritten when nothing
changed, the rules for Jobber days, flags, settings and planned moves (off until switched on), moves cleared once Jobber
shows them, Jobber outages, the 30-minute job's skips, and that only read queries ever reach Jobber.
