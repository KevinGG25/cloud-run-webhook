#!/usr/bin/env zsh
set -o pipefail

cd ~/cloud-run-webhook || exit 1
ts=$(date +%Y%m%d_%H%M%S)
log="backfill_${ts}.log"

caffeinate -ims node backfill_all_jobs.js 2>&1 | tee "$log"
status=${pipestatus[1]}

if [[ $status -eq 0 ]]; then
  osascript -e "display notification \"Backfill finished successfully\" with title \"ServiceM8 → Sheets\" subtitle \"Log: $log\""
  say "Backfill complete"
else
  osascript -e "display notification \"Backfill FAILED — see $log\" with title \"ServiceM8 → Sheets\""
  say "Backfill failed"
fi

echo "Exit status: $status  |  Log: $log"
