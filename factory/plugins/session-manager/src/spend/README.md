# The spend reading

The factory's GCP spend reading, which the process record "GCP spend reading and spike alert"
(storytree's `process_8811951480c4`) runs twice a day. Moved here from the record's inline query by
storytree increment_458525f3d78c.

```bash
node --import tsx factory/plugins/session-manager/src/spend/bins/gcp-spend.ts
```

It reads its values from the `gcpSpend` object of `~/.storytree/factory.json`: `project` (the Google Cloud project),
`billingTable` (the billing export's standard table in that project's `billing_export` dataset) and `budget` (the
monthly budget, a number in AUD). With placeholder values:

```json
{ "gcpSpend": { "project": "your-project-id", "billingTable": "gcp_billing_export_v1_XXXXXX_XXXXXX_XXXXXX", "budget": 100 } }
```

A missing file or field fails the read. The copy to restore the file from is in storytree's library,
`process_8811951480c4`.

It takes a token from `gcloud auth print-access-token`: on the Mint box, where gcloud is the SDK's own copy
(`~/google-cloud-sdk/bin/gcloud`, off the session manager's PATH) with no signed-in account, it signs in with the
box's service-account key (`GOOGLE_APPLICATION_CREDENTIALS`, else `~/.config/gcloud/application_default_credentials.json`,
used only when it is a service-account key); elsewhere with the signed-in account. The box's account reads the export
once the owner has run storytree's `infra/gcp-project/grant-billing-read.ps1`. It lists the configured project's `billing_export` dataset, and
runs one query (a few hundred KB scanned). The query takes this invoice month and the 12 days before today, since the
spike test needs 8 complete days. It only reads: it never enables an API or changes billing, budgets or the
export. It prints JSON:

Every figure below counts only the configured project's usage rows, except `asOf` and `asOfDay` (every project's) and `adjustments` (invoice-level rows).

- `monthToDate`, `projectedMonth` (month-to-date + mean of the last 3 complete days x days left after the as-of day),
  `budget` (the configured one) and `overBudget`;
- `topServices` (top 3, with `share` of month-to-date);
- `daily` (the 8 newest complete days), `newestCompleteDay`, `sevenDayMean` (the 7 days before it) and `daySpike`
  (the newest complete day over 2x that mean and over AUD 10);
- `asOf` (the whole export's newest `usage_end_time`, every project's rows; it lags by hours) and `asOfDay`;
- `adjustments`: this invoice month's invoice-level rows (a goodwill credit, tax), which count toward none of the
  above, since a credit would hide the usage the reading watches.

A day is a Sydney calendar day. Its cost counts whatever invoice month it was billed in, and a day with no rows counts
as zero. The as-of day is still filling, so the day before it is the newest complete one.

`{"empty": true, "reason": "billing export: no tables yet"}` when the export has no table; exit 1 when the read fails.
The record's later steps (logging, the once-per-day alert guard, the owner question) stay in the record.

Tests: `pnpm --filter gcp-spend test` (fixed rows, no call to Google).
