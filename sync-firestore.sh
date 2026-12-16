#!/usr/bin/env bash
set -euo pipefail

PROJECT_ID="targetbank-f62bc"
RULES_FILE="firestore.rules"

deploy_rules() {
  echo "[$(date '+%H:%M:%S')] Mengunggah $RULES_FILE ke Firebase ($PROJECT_ID)..."
  npx -y firebase-tools deploy --only firestore:rules --project "$PROJECT_ID"
  echo "[$(date '+%H:%M:%S')] Selesai: aturan Firestore sudah diperbarui."
}

if [[ "${1:-}" == "--watch" ]]; then
  echo "Memantau perubahan pada $RULES_FILE (tekan Ctrl+C untuk berhenti)..."
  LAST_HASH="$(shasum "$RULES_FILE" | awk '{print $1}')"
  deploy_rules
  while true; do
    sleep 2
    CUR_HASH="$(shasum "$RULES_FILE" | awk '{print $1}')"
    if [[ "$CUR_HASH" != "$LAST_HASH" ]]; then
      LAST_HASH="$CUR_HASH"
      deploy_rules
    fi
  done
else
  deploy_rules
fi
