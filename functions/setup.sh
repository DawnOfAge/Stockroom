#!/usr/bin/env bash
# One-time setup for the server side: OneStepGPS truck locations and the Jobber link. Run it in Google Cloud Shell (shell.cloud.google.com),
# signed in with the Google account that owns the Firebase project:
#
#   git clone https://github.com/DawnOfAge/Stockroom.git && bash Stockroom/functions/setup.sh
#
# It installs the server code, asks you for the OneStepGPS API key and the Jobber app keys (typed
# into hidden prompts, stored only in Google Secret Manager), deploys the functions, can publish the Firestore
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

say "4b/6  Jobber app keys (for foremen's Load assignments)"
echo "From the Jobber Developer Center: open your app, copy the Client ID and Client secret."
echo "The app's Callback / Redirect URL must be exactly:"
echo "  https://$REGION-$PROJECT.cloudfunctions.net/jobberApi/callback"
jb_set() { # name, prompt
  if firebase functions:secrets:access "$1" --project "$PROJECT" 2>/dev/null | grep -qv '^unset$' && ! ask "$1 is already saved. Replace it?"; then echo "Keeping $1."
  else echo "$2 (hidden):"; firebase functions:secrets:set "$1" --project "$PROJECT"; fi
}
if ask "Set up the Jobber keys now?"; then
  jb_set JOBBER_CLIENT_ID "Paste the Jobber Client ID"
  jb_set JOBBER_CLIENT_SECRET "Paste the Jobber Client secret"
else
  # The deploy needs both secrets to exist; "unset" means "not set up yet" to the server.
  tmp=$(mktemp); printf 'unset' > "$tmp"
  for n in JOBBER_CLIENT_ID JOBBER_CLIENT_SECRET; do
    firebase functions:secrets:access "$n" --project "$PROJECT" >/dev/null 2>&1 || firebase functions:secrets:set "$n" --data-file "$tmp" --project "$PROJECT"
  done
  rm -f "$tmp"; echo "Skipped. Run this script again later to add them."
fi

say "4c/6  Claude key (reads receipt pictures)"
echo "From console.anthropic.com: Settings > API keys > Create key. About 3 cents a receipt."
if ask "Set up the receipt reader key now?"; then
  jb_set ANTHROPIC_API_KEY "Paste the Anthropic API key"
else
  tmp=$(mktemp); printf 'unset' > "$tmp"
  firebase functions:secrets:access ANTHROPIC_API_KEY --project "$PROJECT" >/dev/null 2>&1 || firebase functions:secrets:set ANTHROPIC_API_KEY --data-file "$tmp" --project "$PROJECT"
  rm -f "$tmp"; echo "Skipped. Crews can still type receipts in; run this script again later to add it."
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
firebase functions:list --project "$PROJECT" | grep -E 'osgSync|osgApi|jobberApi|receiptApi|sheetApi' || echo "Functions not listed yet; check the deploy output above."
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
