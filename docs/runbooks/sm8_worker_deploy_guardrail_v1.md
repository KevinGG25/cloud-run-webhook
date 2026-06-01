# sm8-worker / sm8-hook — Deploy Guardrail (source-of-truth repo) — v1

## Purpose

**This repository (`KevinGG25/cloud-run-webhook`) is the source of truth for the
Cloud Run services `sm8-worker` and `sm8-hook`** in project `th-ai-agent-467421`.

On 2026-06-01 a wrong-source deploy overwrote `sm8-worker` with an unrelated
app: someone ran `gcloud run deploy sm8-worker --source .` from a **different
repository** (`25h-servicem8-webhook-ingest`, a Python/TS app). That created
bad revisions `sm8-worker-00032-scg` / `sm8-worker-00033-kq4`, which were
rolled back by pinning 100% traffic to the last known-good revision
`sm8-worker-00031-jph` (built from this repo).

This runbook quarantines that hazard here, where the worker actually lives.

> Full incident proof (in the other repo):
> `25h-servicem8-webhook-ingest:docs/proofs/sm8_worker_wrong_source_deploy_rollback_v1.md`

This is **docs-only guidance**. Running the deploy/rollback commands below is a
deliberate operator action, not part of producing this document.

---

## Source Reconciliation (2026-06-01)

A follow-up trace found that this repo's `main` did **not** contain the code
actually running in production: `main` held a primitive 152-line `worker.js`,
while the live revision `sm8-worker-00031-jph` runs a 753-line `worker.js`
(full ServiceM8 poll + metadata hydration + `core.jobs` upsert). The mature
worker had been deployed directly without ever being committed back to git.

This was reconciled by restoring the **authoritative known-good snapshot** —
the Cloud Run build-source ZIP that produced `00031-jph` — into `main`:

```
gs://run-sources-th-ai-agent-467421-us-central1/services/sm8-worker/1776097988.235339-bc97fbd1996b4285a6413f2cd8c24def.zip#1776097988430479
worker.js md5: 6060f6d4dbdac0a08aa7135b14913e97  (753 lines)
```

Restored: `worker.js`, `package.json` (deps: `body-parser`, `express`,
`googleapis`, `node-fetch`, `pg`). `Dockerfile` already matched. The `Makefile`
`deploy-worker` target was also corrected — it previously pointed at the
do-nothing stub `./sm8-worker/` and used the wrong API-key secret name; it now
deploys `--source .` with the same env/secret/Cloud SQL config as the live
revision. After this reconciliation, `main` faithfully reproduces production.

> Note: `./sm8-worker/index.js` is a 247-byte stub (`{"worker":"ok"}`), **not**
> the real worker. The real worker is the root `worker.js`.

---

## ⚠️ Quarantine / Wrong-Source Hazard

- **Only deploy `sm8-worker` and `sm8-hook` from THIS repo
  (`cloud-run-webhook`).** The worker entrypoint is `worker.js` (Node 20,
  `express` + `pg`); the hook is `sm8-hook/`.
- **Never deploy `25h-servicem8-webhook-ingest` to `sm8-worker`.** It is a
  different application and will break the ServiceM8 poll loop.
- Treat any `sm8-worker` revision whose image digest or build-source ZIP does
  not match the known-good values below as **untrusted** until traced back to a
  commit in this repo.
- The branch `claude/fix-python3-spawn-2026-06-01` belongs to the *other* repo
  and must never be deployed to `sm8-worker`.

---

## Service Facts

| Field | Value |
| --- | --- |
| Worker service | `sm8-worker` |
| Hook service | `sm8-hook` |
| Project | `th-ai-agent-467421` |
| Region | `us-central1` |
| Worker URL | `https://sm8-worker-e3mlbgk7ca-uc.a.run.app` |
| Worker service account | `sm8-worker@th-ai-agent-467421.iam.gserviceaccount.com` |
| Hook service account | `sm8-webhook@th-ai-agent-467421.iam.gserviceaccount.com` |
| Cloud SQL instance | `th-ai-agent-467421:us-east5:servicem8-sync-db` |
| Pub/Sub topic | `sm8-events` |

### Known-good worker revision (rollback target)

| Field | Value |
| --- | --- |
| Revision | `sm8-worker-00031-jph` |
| Image digest | `sha256:122a45989b39e1796a86627072f306a2690ea34d21d302947dc282d310485793` |
| Build source ZIP | `gs://run-sources-th-ai-agent-467421-us-central1/services/sm8-worker/1776097988.235339-bc97fbd1996b4285a6413f2cd8c24def.zip#1776097988430479` |
| Built from | this repo (`worker.js`), 2026-04-13 |

### Worker env var names (values not recorded — secret-backed)

Declared in `worker.js`: `INSTANCE_CONNECTION_NAME`, `WEBHOOK_URL_TOKEN`,
`DB_NAME`, `DB_USER`, `DB_PASSWORD`, `SM8_API_KEY`.

---

## Pre-Deploy Checklist (run before ANY `sm8-worker` deploy)

1. **Confirm you are in THIS repo:**
   ```bash
   pwd                       # .../cloud-run-webhook
   git remote get-url origin # git@github.com:KevinGG25/cloud-run-webhook.git
   git branch --show-current
   git status --short
   git log --oneline -1
   ```
2. Confirm you are **not** in `25h-servicem8-webhook-ingest` and not deploying
   that app.
3. Record the current live revision **before** deploying:
   ```bash
   gcloud run services describe sm8-worker --region=us-central1 \
     --project=th-ai-agent-467421 \
     --format="value(status.traffic.revisionName, status.traffic.percent)"
   ```
4. Deploy with `--no-traffic` so the new revision is created without taking
   production traffic, then promote only after verification. Prefer the
   Makefile target so source/flags are consistent:
   ```bash
   make deploy-worker        # gcloud run deploy sm8-worker ... from this repo
   # (add --no-traffic for a canary; promote after step 5)
   ```
5. Verify the new revision's logs show: `--- Worker Startup ---`,
   `[OK] Database connection successful`, `core.jobs` found, and a completed
   `--- Begin/End ServiceM8 Poll ---` cycle with jobs upserted. Only then shift
   traffic.

---

## Verify Current State (read-only)

```bash
gcloud run services describe sm8-worker --region=us-central1 \
  --project=th-ai-agent-467421 \
  --format="yaml(status.traffic, status.latestReadyRevisionName)"

gcloud logging read 'resource.type="cloud_run_revision"
  AND resource.labels.service_name="sm8-worker"' \
  --project=th-ai-agent-467421 --limit=25 --freshness=2h \
  --format="value(timestamp, textPayload)"
```

---

## Rollback (operator action — pin traffic to known-good)

If a bad revision is serving, restore the known-good revision:

```bash
gcloud run services update-traffic sm8-worker \
  --to-revisions=sm8-worker-00031-jph=100 \
  --region=us-central1 --project=th-ai-agent-467421
```

Then confirm:

```bash
gcloud run services describe sm8-worker --region=us-central1 \
  --project=th-ai-agent-467421 \
  --format="value(status.traffic.revisionName, status.traffic.percent)"
```

---

## Recurring-hazard note

Prior wrong-source triage already exists on disk under
`…/25th_Hour_Systems_Build/apps/sm8-worker-src/sm8-worker-src/{failed,live}/unpacked/`
(March 2026). This is a **repeating** confusion between this repo and the
unrelated `25h-servicem8-webhook-ingest` app. Always start a worker deploy from
this repo's root and verify `git remote get-url origin` first.
