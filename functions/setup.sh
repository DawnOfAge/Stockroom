#!/usr/bin/env bash
# One-time setup for OneStepGPS truck locations. Run it in Google Cloud Shell (shell.cloud.google.com),
# signed in with the Google account that owns the Firebase project:
#
#   git clone https://github.com/DawnOfAge/Stockroom.git && bash Stockroom/functions/setup.sh
#
# It installs the server code, asks you for the OneStepGPS API key (typed into a hidden prompt,
# stored only in Google Secret Manager), deploys the two functions, can publish the Firestore
# rules if you say yes, then checks that truck locations are coming in.
set -euo pipefail
PROJECT=stockroom-743b4
REGION=northamerica-northeast1
cd "$(dirname "$0")/.."

say() { printf '\n\033[1m== %s\033[0m\n' "$*"; }
ask() { local a; read -r -p "$1 [y/N] " a; [[ "$a" =~ ^[Yy] ]]; }

say "1/6  Firebase tools"
if ! command -v firebase >/dev/null 2>&1; then npm install -g firebase-tools; fi
firebase --version

say "2/6  Sign in to Firebase"
if ! firebase projects:list >/dev/null 2>&1; then firebase login --no-localhost; fi
firebase use "$PROJECT"

say "3/6  Install the server code"
(cd functions && npm ci --no-audit --no-fund)

say "4/6  OneStepGPS API key"
echo "Create the key in OneStepGPS: Settings > API Keys. Paste it at the prompt below (it stays hidden)."
if firebase functions:secrets:access ONESTEPGPS_KEY --project "$PROJECT" >/dev/null 2>&1 && ! ask "A key is already saved. Replace it?"; then
  echo "Keeping the saved key."
else
  firebase functions:secrets:set ONESTEPGPS_KEY --project "$PROJECT"
fi

say "5/6  Deploy (the project must be on the Blaze plan)"
echo "If it asks to enable Google APIs or set an image cleanup policy, answer yes."
firebase deploy --only functions --project "$PROJECT"
echo
head -1 firestore.rules
if ask "Publish these Firestore rules now? (Say no if you publish rules yourself in the console.)"; then
  firebase deploy --only firestore:rules --project "$PROJECT"
else
  echo "Skipped. Publish firestore.rules (v94) in Firebase console > Firestore > Rules before using the feature."
fi

say "6/6  Check it works"
firebase functions:list --project "$PROJECT" | grep -E 'osgSync|osgApi' || echo "Functions not listed yet; check the deploy output above."
echo "Running the first location sync now..."
gcloud scheduler jobs run "firebase-schedule-osgSync-$REGION" --location "$REGION" --project "$PROJECT" >/dev/null 2>&1 || echo "(Couldn't start it early; it runs by itself within 5 minutes.)"
TOKEN=$(gcloud auth print-access-token 2>/dev/null || true)
URL="https://firestore.googleapis.com/v1/projects/$PROJECT/databases/(default)/documents/wfGpsMeta/sync"
for i in $(seq 1 20); do
  sleep 15
  OUT=$(curl -s -H "Authorization: Bearer $TOKEN" "$URL" || true)
  if echo "$OUT" | grep -q '"ok"'; then
    if echo "$OUT" | grep -q '"booleanValue": true'; then
      N=$(echo "$OUT" | grep -A1 '"devices"' | grep -o '[0-9]\+' | head -1)
      echo "PASS: OneStepGPS connected, ${N:-?} tracker(s) found."
      echo "Next, in the app: open each truck > Location > Link GPS tracker."
      exit 0
    fi
    echo "FAIL: $(echo "$OUT" | grep -A1 '"error"' | tail -1 | sed 's/.*"stringValue": //')"
    echo "If it says the key was refused, run this script again and replace the key."
    exit 1
  fi
  echo "  waiting for the first sync... ($((i * 15))s)"
done
echo "No result after 5 minutes. Check the logs: firebase functions:log --only osgSync"
