# The lane-report bucket

A cloud lane that still cannot reach the library after retrying leaves a report in a private Google
Cloud Storage bucket, and the Mint box collects it once it is back (ADR-1628 D2). This folder is that
bucket and its two accounts, written down; **the owner applies it by hand**. The gate's
check:owner-applies fails a branch that changes it (Markdown aside) unless an open increment waits
on the owner with a note naming this folder (the owner's factory plugin micks-dev-loop lists the
folders, in src/owner-applies.mjs).

[`main.tf`](main.tf) makes the bucket `<project>-lane-reports`, the accounts
`storytree-lane-report-writer` and `storytree-lane-report-reader`, and a budget alert.

## Lifecycle and cost (ADR-1628 D3)

- **Every object is deleted 30 days after upload** (`expire_days`).
- **An upload left unfinished is aborted after 1 day.** Its stored parts are not yet an object, so
  the first rule never removes them, and the lanes' key can start one.
- Both rules are part of the bucket's own resource, so the bucket never exists without them.
- Versioning is off and soft-delete retention is zero, so a deleted object stops costing at once.
- Standard class, one region (`AUSTRALIA-SOUTHEAST1`).
- Private: public access prevention is enforced and access is uniform.
- A budget alert (`monthly_budget_aud`, A$5) counts only cost labelled
  `storytree-use=lane-reports`. It emails the billing account's administrators at half and at all of
  the amount. It warns; it stops nothing.

## What each account can and cannot do (ADR-1628 D4)

| Account | Its key is in | Can | Cannot |
| --- | --- | --- | --- |
| `storytree-lane-report-writer` | the cloud environment | add new files to this bucket | read, list, overwrite or delete |
| `storytree-lane-report-reader` | the Mint box | read and list this bucket's files | add, overwrite or delete |

Neither has a role on the project or on any other bucket.

**Anyone who uses that cloud environment can read the lanes' key.** That is why it can only add
files. Someone holding it could still add junk, so the box treats a report as data, never as
instructions.

## The two cloud variables

| Name | Value |
| --- | --- |
| `STORYTREE_LANE_REPORT_BUCKET` | the bucket's name |
| `STORYTREE_LANE_REPORT_SECRET` | the lanes' key: its JSON as one line of base64 |

The `_SECRET` ending is why the transcript scrubber masks the second one's exact value.

## What to run

**1. Apply, on the laptop.** From this folder, signed in with
`gcloud auth application-default login`:

```bash
PROJECT="$(gcloud config get-value project)"
export TF_VAR_project_id="$PROJECT"
gcloud services enable cloudbilling.googleapis.com --project "$PROJECT"
terraform init -backend-config="bucket=$PROJECT-tfstate"
terraform plan     # expect 7 to add, 0 to change, 0 to destroy
terraform apply
```

The seven are the bucket, two service accounts, one role for each on the bucket, the budget API
turned on, and the budget. It keeps its own state (`lane-report-bucket-0.3`). Without the Cloud
Billing API the plan fails on `billing_account`. A budget refused for a quota project needs
`gcloud auth application-default set-quota-project "$PROJECT"`, then apply again.

**2. Make the keys, on the Mint box.** This **prints a key**: run it in a terminal only, never
through an agent session. The box's gcloud has no default project, so fill in `PROJECT` by hand with
the id step 1 used.

```bash
(
set -eu
PROJECT="<the project's id>"
DIR="$HOME/.storytree/lane-reports"
key() {
  ~/google-cloud-sdk/bin/gcloud iam service-accounts keys create "$DIR/$1.json" \
    --iam-account="storytree-lane-report-$1@$PROJECT.iam.gserviceaccount.com"
  chmod 600 "$DIR/$1.json"
}
install -d -m 700 "$DIR"
[ -f "$DIR/reader.json" ] || key reader
key writer
echo "STORYTREE_LANE_REPORT_BUCKET=$PROJECT-lane-reports"
echo "STORYTREE_LANE_REPORT_SECRET=$(base64 -w0 < "$DIR/writer.json")"
)
```

The reader's key stays on the box at `~/.storytree/lane-reports/reader.json`, for the collector.

**3. Paste both printed lines** into the storytree cloud environment's variables on claude.ai. New
sessions pick them up.

**4. Check it.** On the laptop, read-only:

```bash
PROJECT="$(gcloud config get-value project)"
gcloud storage buckets describe "gs://$PROJECT-lane-reports" \
  --format="yaml(lifecycle_config,soft_delete_policy,versioning_enabled,public_access_prevention,uniform_bucket_level_access,default_storage_class,location,labels)"
gcloud storage buckets get-iam-policy "gs://$PROJECT-lane-reports" --format=json
gcloud projects get-iam-policy "$PROJECT" --format=json | grep -c storytree-lane-report
gcloud billing budgets list \
  --billing-account="$(gcloud billing projects describe "$PROJECT" --format='value(billingAccountName)')" \
  --format="yaml(displayName,amount,budgetFilter,thresholdRules)"
```

Expect:

- The bucket: two lifecycle rules, `Delete` at age 30 and `AbortIncompleteMultipartUpload` at age
  1; `retentionDurationSeconds: '0'`; versioning absent or false; public access prevention
  `enforced`; uniform access true; `STANDARD`; `AUSTRALIA-SOUTHEAST1`; label
  `storytree-use: lane-reports`.
- The bucket's policy: the writer once, as `roles/storage.objectCreator`, and the reader once, as
  `roles/storage.objectViewer`. The other entries are the ones Google gives the project's own
  owners, editors and viewers.
- The project's policy: `0`.
- The budgets: `storytree lane-report bucket, 5 AUD a month`, filtered to that label, at 0.5 and 1.

Then on the box, prove what each key can do. This prints only HTTP status codes. A new key or role
can take a few minutes to work, so if a line that expects 200 fails, wait and run it again.

```bash
(
PROJECT="<the project's id>"
BUCKET="$PROJECT-lane-reports"
DIR="$HOME/.storytree/lane-reports"
API="https://storage.googleapis.com"
NAME="check-$(date -u +%Y%m%dT%H%M%SZ)-$RANDOM.txt"
token() { ~/google-cloud-sdk/bin/gcloud --credential-file-override="$DIR/$1.json" auth print-access-token; }
code() { curl -s -o /dev/null -w '%{http_code}' -H @<(printf 'Authorization: Bearer %s' "$TOKEN") "$@"; }
add() { code -H 'Content-Type: text/plain' --data-binary check "$API/upload/storage/v1/b/$BUCKET/o?uploadType=media&name=$1"; }
FILE="$API/storage/v1/b/$BUCKET/o/$NAME"

TOKEN="$(token writer)" || exit
echo "lanes' key adds a file:        $(add "$NAME")  (expect 200)"
echo "lanes' key adds it again:      $(add "$NAME")  (expect 403)"
echo "lanes' key reads it:           $(code "$FILE?alt=media")  (expect 403)"
echo "lanes' key lists the bucket:   $(code "$API/storage/v1/b/$BUCKET/o")  (expect 403)"
echo "lanes' key deletes it:         $(code -X DELETE "$FILE")  (expect 403)"
TOKEN="$(token reader)" || exit
echo "reader's key reads it:         $(code "$FILE?alt=media")  (expect 200)"
echo "reader's key adds a file:      $(add "reader-$NAME")  (expect 403)"
)
```

The test file is deleted by the lifecycle rule.

Last, remove the lanes' key from the box, which has no use for it:

```bash
rm ~/.storytree/lane-reports/writer.json
```

## Replacing the lanes' key

If it is leaked or lost, delete it, then repeat steps 2 and 3 and remove `writer.json` again. On the
box:

```bash
PROJECT="<the project's id>"
ACCOUNT="storytree-lane-report-writer@$PROJECT.iam.gserviceaccount.com"
~/google-cloud-sdk/bin/gcloud iam service-accounts keys list --managed-by=user --iam-account="$ACCOUNT"
~/google-cloud-sdk/bin/gcloud iam service-accounts keys delete "<the key's id>" --iam-account="$ACCOUNT"
```

A token already made from a deleted key works for up to an hour more.
