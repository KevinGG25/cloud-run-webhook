PROJECT := th-ai-agent-467421
REGION  := us-central1
TOPIC   := sm8-events

HOOK_SERVICE   := sm8-hook
WORKER_SERVICE := sm8-worker

SA_HOOK   := sm8-webhook@$(PROJECT).iam.gserviceaccount.com
SA_WORKER := sm8-worker@$(PROJECT).iam.gserviceaccount.com

SECRET_NAME := sm8-webhook-secret

# sm8-worker runtime config — must match the deployed known-good revision
# (sm8-worker-00031-jph). Cloud SQL instance for the ServiceM8 sync DB:
SQL_INSTANCE := th-ai-agent-467421:us-east5:servicem8-sync-db
# Provide at deploy time; never commit the token value:
#   make deploy-worker WEBHOOK_URL_TOKEN=...
WEBHOOK_URL_TOKEN ?=

export CLOUDSDK_CORE_PROJECT=$(PROJECT)
export CLOUDSDK_RUN_REGION=$(REGION)

.PHONY: setup-infra setup-apis setup-iam setup-topic hook-url deploy-hook deploy-worker

setup-apis:
	gcloud services enable run.googleapis.com pubsub.googleapis.com secretmanager.googleapis.com artifactregistry.googleapis.com cloudbuild.googleapis.com

setup-topic:
	@if ! gcloud pubsub topics describe "$(TOPIC)" >/dev/null 2>&1; then \
	  gcloud pubsub topics create "$(TOPIC)"; \
	fi

setup-iam:
	# Hook SA roles
	gcloud projects add-iam-policy-binding "$(PROJECT)" --member="serviceAccount:$(SA_HOOK)" --role="roles/logging.logWriter"
	gcloud projects add-iam-policy-binding "$(PROJECT)" --member="serviceAccount:$(SA_HOOK)" --role="roles/pubsub.publisher"
	gcloud projects add-iam-policy-binding "$(PROJECT)" --member="serviceAccount:$(SA_HOOK)" --role="roles/secretmanager.secretAccessor"
	# Worker SA roles (publisher/subscriber + sheets/drive via OAuth scopes at runtime)
	gcloud projects add-iam-policy-binding "$(PROJECT)" --member="serviceAccount:$(SA_WORKER)" --role="roles/logging.logWriter"
	gcloud projects add-iam-policy-binding "$(PROJECT)" --member="serviceAccount:$(SA_WORKER)" --role="roles/pubsub.subscriber"
	gcloud projects add-iam-policy-binding "$(PROJECT)" --member="serviceAccount:$(SA_WORKER)" --role="roles/secretmanager.secretAccessor"
	gcloud projects add-iam-policy-binding "$(PROJECT)" --member="serviceAccount:$(SA_WORKER)" --role="roles/datastore.user"

setup-infra: setup-apis setup-topic setup-iam
	@if ! gcloud secrets describe "$(SECRET_NAME)" >/dev/null 2>&1; then \
	  openssl rand -hex 24 | gcloud secrets create "$(SECRET_NAME)" --data-file=- ; \
	fi
	@echo "Infra OK"

deploy-hook:
	gcloud run deploy "$(HOOK_SERVICE)" \
	  --source ./sm8-hook \
	  --service-account="$(SA_HOOK)" \
	  --allow-unauthenticated \
	  --set-env-vars=MODE=pubsub,PUBSUB_TOPIC="$(TOPIC)" \
	  --set-secrets=WEBHOOK_SHARED_SECRET="$(SECRET_NAME):latest" \
	  --region="$(REGION)" --project="$(PROJECT)"

# Deploys the root worker.js (NOT ./sm8-worker, which is a do-nothing stub).
# Flags mirror the known-good revision sm8-worker-00031-jph. Pass
# WEBHOOK_URL_TOKEN at deploy time. For a safe rollout add --no-traffic, verify
# the new revision's logs (DB OK, core.jobs found, jobs upserted), then promote.
deploy-worker:
	gcloud run deploy "$(WORKER_SERVICE)" \
	  --source . \
	  --service-account="$(SA_WORKER)" \
	  --no-allow-unauthenticated \
	  --add-cloudsql-instances="$(SQL_INSTANCE)" \
	  --set-env-vars=INSTANCE_CONNECTION_NAME="$(SQL_INSTANCE)",WEBHOOK_URL_TOKEN="$(WEBHOOK_URL_TOKEN)" \
	  --set-secrets=DB_NAME=DB_NAME:latest,DB_USER=DB_USER:latest,DB_PASSWORD=DB_PASSWORD:latest,SM8_API_KEY=servicem8_api_key:latest \
	  --region="$(REGION)" --project="$(PROJECT)"

hook-url:
	@URL=$$(gcloud run services describe "$(HOOK_SERVICE)" --region="$(REGION)" --project="$(PROJECT)" --format='value(status.url)'); \
	SEC=$$(gcloud secrets versions access latest --project="$(PROJECT)" --secret "$(SECRET_NAME)"); \
	echo $$URL"?secret="$$SEC
