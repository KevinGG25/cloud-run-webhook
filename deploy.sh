#!/usr/bin/env bash
set -euo pipefail
PROJECT="th-ai-agent-467421"
REGION="us-central1"
SERVICE="sm8-hook"
SA_EMAIL="sm8-webhook@th-ai-agent-467421.iam.gserviceaccount.com"
TOPIC="sm8-events"
SECRET_NAME="sm8-webhook-secret"

gcloud run deploy "$SERVICE" \
  --source . \
  --region="$REGION" \
  --project="$PROJECT" \
  --allow-unauthenticated \
  --service-account="$SA_EMAIL" \
  --set-env-vars=MODE=pubsub,PUBSUB_TOPIC="$TOPIC",PROJECT_ID="$PROJECT",SECRET_NAME="$SECRET_NAME"
