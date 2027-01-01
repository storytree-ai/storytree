# The lane-report bucket

A cloud lane that still cannot reach the library after retrying leaves a report in a private Google
Cloud Storage bucket, and the Mint box collects it once it is back (ADR-1628 D2). This folder is that
bucket and who may use it, written down; **the owner applies it by hand**. The gate's
check:owner-applies fails a branch that changes it (Markdown aside) unless an open increment waits
on the owner with a note naming this folder (the owner's factory plugin micks-dev-loop lists the
folders, in src/owner-applies.mjs).

[`main.tf`](main.tf) makes the bucket `<project>-lane-reports`, the account
`storytree-lane-report-writer`, the Mint box's read access and a budget alert.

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

## Who can do what (ADR-1628 D4, ADR-1663)

| Account | Its key is in | Can, in this bucket | Cannot |
| --- | --- | --- | --- |
| `storytree-lane-report-writer` | claude.ai, as a network secret | add new files | read, list, overwrite or delete |
| `storytree-mint`, the Mint box's existing login | the Mint box, already | read and list files | add, overwrite or delete |

**A lane never holds a key.** It uploads with no sign-in, and Anthropic's proxy adds one after the
request has left the session. Any session in that cloud environment can still *use* the key, so it
can only add files, and the box treats a report as data, never as instructions.

The one cloud variable is `STORYTREE_LANE_REPORT_BUCKET`, the bucket's name. It is not a secret.

## What to run

Everything is done on the laptop, already signed in to Google, in **one Windows PowerShell window**
kept open throughout, and then in the browser. Nothing is done on the Mint box. Step 2 makes a key:
run it yourself, never through an agent session, and never paste the key into a chat.

**1. Apply.** From this folder, in a checkout of an up-to-date `main`:

```powershell
$PROJECT = gcloud config get-value project
$env:TF_VAR_project_id = $PROJECT
terraform init "-backend-config=bucket=$PROJECT-tfstate"
terraform plan
```

Where the bucket was applied before 2026-12-30, expect
`Plan: 1 to add, 1 to change, 2 to destroy.`:

- add: the Mint box's read access to the bucket;
- change: the description of `storytree-lane-report-writer`;
- destroy: the account `storytree-lane-report-reader` and its role, which nothing uses.

The bucket and the budget must not be in the list. If they are, or the counts differ, stop and say
so. Otherwise:

```powershell
terraform apply
```

**2. Make one key**, into a file on the laptop:

```powershell
$KEY = "$env:USERPROFILE\lane-report-writer.json"
gcloud iam service-accounts keys create $KEY "--iam-account=storytree-lane-report-writer@$PROJECT.iam.gserviceaccount.com"
Get-Content -Raw $KEY | Set-Clipboard
```

The last line copies the key, ready to paste in step 3.

**3. Store it as a network secret.** At [claude.ai/code](https://claude.ai/code), open the storytree
cloud environment for editing, select the **Network secrets** row, then **Add secret**:

| Field | Value |
| --- | --- |
| Secret type | **GCP access token (with Service Account Key)** |
| GCP service account key (JSON) | paste (Ctrl+V) |
| Scopes | `https://www.googleapis.com/auth/devstorage.read_write` |
| Subject | leave empty |
| Allowed websites | `storage.googleapis.com` |

Select **Add**. If that secret type is not offered, stop, do step 5 and say so. Do not leave the
scope empty: the proxy would then ask Google for a much wider one. The type's name was seen in the
form on 2026-12-29; the other field names are from Anthropic's documentation and may read slightly
differently.

**4. Add the bucket's name.** In the same dialog, select **Environment variables** and add the line
this prints, then **Save changes**:

```powershell
"STORYTREE_LANE_REPORT_BUCKET=$PROJECT-lane-reports"
```

**5. Delete the key file**, and clear the clipboard:

```powershell
Remove-Item $KEY
Test-Path $KEY
Set-Clipboard -Value " "
```

`Test-Path` must print `False`. If Windows clipboard history is on, press Win+V and choose
**Clear all** too.

Then say it is done. A session runs the checks below.

## Checks

**From a new cloud session** in that environment. It holds no key, and these print only HTTP status
codes:

```bash
(
API="https://storage.googleapis.com"
BUCKET="$STORYTREE_LANE_REPORT_BUCKET"
NAME="check-$(date -u +%Y%m%dT%H%M%SZ)-$RANDOM.txt"
FILE="$API/storage/v1/b/$BUCKET/o/$NAME"
code() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
add() { code -H 'Content-Type: text/plain' --data-binary check "$API/upload/storage/v1/b/$BUCKET/o?uploadType=media&name=$NAME"; }

echo "adds a file:            $(add)  (expect 200)"
echo "overwrites it:          $(add)  (expect 403)"
echo "reads it:               $(code "$FILE?alt=media")  (expect 403)"
echo "lists the bucket:       $(code "$API/storage/v1/b/$BUCKET/o")  (expect 403)"
echo "deletes it:             $(code -X DELETE "$FILE")  (expect 403)"
echo "ordinary download:      $(code -r 0-0 "$API/chrome-for-testing-public/130.0.6723.58/linux64/chromedriver-linux64.zip")  (expect 206)"
)
```

- A new key or role can take a few minutes to work: if the first line is not 200, wait and run it
  again.
- 401 on the first line means no sign-in was added: look at the secret's entry on claude.ai, which
  says **Not sent** and why when the proxy does not use it.
- 502 means the proxy could not get a sign-in from Google with the key.
- The box passes over files named `check-<time>-<number>.txt`, and the lifecycle rule deletes them.

**From the Mint box**, within 5 minutes of step 1, the dispatcher reads the bucket by itself. Until
then it says once that reports are not collected, because Google answers 403. Run in the storytree
checkout:

```bash
node factory/plugins/micks-agent-runner/src/health.mjs --all | grep "lane reports"
```

Expect `lane reports: <n> recorded, <n> refused`.

**From the laptop**, read-only, in the same PowerShell window or after setting `$PROJECT` again:

```powershell
gcloud storage buckets describe "gs://$PROJECT-lane-reports"
gcloud storage buckets get-iam-policy "gs://$PROJECT-lane-reports"
gcloud iam service-accounts keys list --managed-by=user "--iam-account=storytree-lane-report-writer@$PROJECT.iam.gserviceaccount.com"
```

Expect:

- The bucket: two lifecycle rules, `Delete` at age 30 and `AbortIncompleteMultipartUpload` at age
  1; soft-delete retention 0; versioning absent or false; public access prevention `enforced`;
  uniform access true; `STANDARD`; `AUSTRALIA-SOUTHEAST1`; label `storytree-use: lane-reports`.
- Its policy: `storytree-lane-report-writer` once, as `roles/storage.objectCreator`, and
  `storytree-mint` once, as `roles/storage.objectViewer`. The other entries are the ones Google
  gives the project's own owners, editors and viewers.
- One key.

## Replacing the lanes' key

If it is leaked or lost, list the keys with the last command above and delete the old one:

```powershell
gcloud iam service-accounts keys delete "<the key's id>" "--iam-account=storytree-lane-report-writer@$PROJECT.iam.gserviceaccount.com"
```

Delete the old secret on claude.ai, then repeat steps 2, 3 and 5. A sign-in already made from a
deleted key works for up to an hour more.

## Starting from nothing

In a project that has never had this bucket, first run
`gcloud services enable cloudbilling.googleapis.com`, without which the plan fails on
`billing_account`. Step 1 then adds 6: the bucket, the writer account, one role each for the writer
and the Mint box, the budget API turned on, and the budget. `storytree-mint` must already exist. A
budget refused for a quota project needs
`gcloud auth application-default set-quota-project $PROJECT`, then apply again.
