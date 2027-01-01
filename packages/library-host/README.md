# Storytree's library on Mint

Operator tooling for ADR-1512, not a product package. Storytree's own library is
Postgres 16 on the Mint box; these scripts provision its roles, back it up to Cloud
Storage every six hours, and prove a backup restores. Run from the repository root
with Node 24, installed workspace dependencies, PostgreSQL 16 clients and the
existing Google Cloud SDK.

The Cloud SQL rehearsal, cutover and rollback (`rehearsal`, `rollback-rehearsal`,
`cutover.sh`, `rollback.sh`) were retired with the Cloud SQL instance on
2026-10-15, after its databases were exported to the bucket's `archive/`.

The library is the three 0.3 databases: `storytree_storytree`,
`storytree-activity` and `storytree-trunks`. 0.2's frozen `storytree` database was
never moved here (owner, 2026-10-07: "we dont need backups for 0.2"); its final
export sits under `archive/` in the bucket.

The backups also carry `storytree-lag`, the lag runner's history
(`src/lag-box.mjs` in Mick's factory plugin micks-dev-loop): each action's baseline, its runs and the
reasons recorded by `pnpm lag:box rebaseline`. The runs could be measured again;
the reasons could not. They also carry `storytree-quality`, the QA ledger
(code review, now the micks-dev-loop factory plugin): every change-reviewer return, hit and answer, which
ADR-0956 D7's ten-review refusal counts; a review cannot be re-run. Both are made
on Mint by their own packages.

Every machine-changing script needs a read-only review and a dry run before its
real run. `setup.sh` is the exact previously reviewed script the owner ran with
sudo. A lane does not have sudo and does not rerun it.

## Reaching it by a remote name

Over the tailnet (the box's machine name, its Tailscale names or its tailnet address) the
library answers only over TLS, and storytree trusts its certificate only where the
address names it (ADR-0997 D1): no build of storytree trusts it, and an address
with no `sslrootcert` trusts Node's authorities alone, so it is refused
`untrusted-server`. `src/mint-library.crt` is that certificate's public half,
committed because it is not a secret (ADR-0943 D3). It is a certificate that
cannot sign for other hosts (ADR-0997 D4): issued CA:FALSE, SHA-256
4F:4E:25:4E:…:A8:AA:AD. Its predecessor (90:B0:79:84:…:D3:F1:71, CA:TRUE) was retired
on 2026-10-12 and its key destroyed, so no build that pinned it trusts anything now.

- The laptop keeps its own copy at `%USERPROFILE%\.storytree\0.3\mint-library.crt`,
  and its library is
  `postgres://storytree_library@<box>:5432/postgres?sslrootcert=<home>/.storytree/0.3/mint-library.crt`,
  `<box>` the box's machine name and `<home>` the laptop's home folder.
  Nothing that tidies the storytree home may remove that file.
- CI's two jobs that read the library (`capability-list.yml`, `own-health.yml`)
  name this file in the checkout:
  `?sslrootcert=$GITHUB_WORKSPACE/packages/library-host/src/mint-library.crt`.
- A new development machine copies `mint-library.crt` somewhere it keeps, then sets
  its library to the box's address with `?sslrootcert=<that absolute path>`.
- The box itself reaches the library at `127.0.0.1`: loopback, no TLS, no file.

## Setup

Owner-only, on an unprepared Mint host:

```sh
sudo bash packages/library-host/src/setup.sh --dry-run
sudo bash packages/library-host/src/setup.sh
```

The service must be active and `psql -X -d postgres -c 'select 1'` must work as
the box's own account over the local socket. The Mint ADC service account must have Object
Creator and Object Viewer on the cloud project's `gs://<project>-library-backups`, without
Object Admin or delete permission, and only on objects under **backups/**: the
condition in `backups-only.yaml` (a list counts when its prefix is under
backups/). Cloud Storage lifecycle rules, never the box, delete backups: frequent
`backups/2` after 30 days, `backups/weekly/` after 56 days and `backups/monthly/`
after 365 days. `backups/2` is deliberately the owner's selected frequent prefix.
These three rules replace the former broad 30-day `backups/` rule, which would
otherwise catch the weekly and monthly copies. Seven-day soft delete stays;
`archive/` never expires. The owner-only commands are under **Backup and restore
proof** below; a lane never runs them or changes the bucket.

The owner sets that condition from the repository root on the laptop, with his
own login. Conditions need the bucket's uniform access, so the first command must
print `True`; the conditional grants go on before the plain ones come off, so a
backup in between still uploads. `PROJECT` is the cloud project's id, which
`backups-only.yaml` holds as `<project>`:

```sh
PROJECT="$(gcloud config get-value project)"
sed "s/<project>/$PROJECT/" packages/library-host/src/backups-only.yaml > backups-only.applied.yaml
gcloud storage buckets describe gs://$PROJECT-library-backups --format="value(uniform_bucket_level_access)"
gcloud storage buckets add-iam-policy-binding gs://$PROJECT-library-backups --member=serviceAccount:storytree-mint@$PROJECT.iam.gserviceaccount.com --role=roles/storage.objectCreator --condition-from-file=backups-only.applied.yaml
gcloud storage buckets add-iam-policy-binding gs://$PROJECT-library-backups --member=serviceAccount:storytree-mint@$PROJECT.iam.gserviceaccount.com --role=roles/storage.objectViewer --condition-from-file=backups-only.applied.yaml
gcloud storage buckets remove-iam-policy-binding gs://$PROJECT-library-backups --member=serviceAccount:storytree-mint@$PROJECT.iam.gserviceaccount.com --role=roles/storage.objectCreator --condition=None
gcloud storage buckets remove-iam-policy-binding gs://$PROJECT-library-backups --member=serviceAccount:storytree-mint@$PROJECT.iam.gserviceaccount.com --role=roles/storage.objectViewer --condition=None
gcloud storage buckets get-iam-policy gs://$PROJECT-library-backups --format=json
rm backups-only.applied.yaml
```

The last prints the policy: `storytree-mint` appears only in the two bindings
titled `backups-only`. The next six-hourly run's line in
`~/storytree-lanes/library-backups/timer.log` confirms the box still uploads.

## An offline copy

The owner keeps a copy off every cloud: on the laptop, with his own gcloud login,
`gpg` (Gpg4win on Windows) and `tar`, from the repository root:

```sh
node packages/library-host/src/pull-offline.mjs --out E:\ --recipient <his gpg key> [--project <cloud project id>]
```

It takes the newest backup across `backups/`, `backups/weekly/` and
`backups/monthly/` whose manifest checks out and whose every dump is in the
bucket at the manifest's size, newest by when its manifest was written, not by
its name. It checks each dump's size and SHA-256, adds every object under
archive/, and writes one gpg-encrypted tar, `storytree-library-<timestamp-id>.tar.gpg`,
into the `--out` folder, printing its path, size and SHA-256. The encrypted tar
keeps the backup's tier-qualified folder; the output filename uses only its
timestamp-id basename. The bucket is the cloud project's `<project>-library-backups`, the
project given with `--project` or else the gcloud login's own. Without `--recipient`, gpg asks for a passphrase instead. The
unencrypted download is deleted however the run ends, and an existing file is
never overwritten. `gpg --decrypt <file> | tar -xf -` opens it; each dump is
`pg_dump -Fc` and restores with `pg_restore`, as the restore proof below does.

```sh
node packages/library-host/src/host.mjs provision --dry-run
node packages/library-host/src/host.mjs provision
node --import tsx packages/library-host/src/smoke.mjs --dry-run
node --import tsx packages/library-host/src/smoke.mjs
```

`host.mjs provision` creates `storytree_library` with LOGIN and CREATEDB and as
NOSUPERUSER and NOCREATEROLE; it owns each database and its objects. On the box
today it also holds CREATEROLE, which experiment arms and `study-role.mjs` need,
so on a newly provisioned box a superuser runs
`ALTER ROLE storytree_library CREATEROLE`. Address connections
already act as a database's owner when permitted (library contract 8.3); there is
no Cloud IAM dependency in this address path (contracts 15.1 and 10.12–10.13).
The CI role keeps the name it had before the library moved here,
`storytree-ci-health@<project>.iam`, so the row policies still name the
right role. On Mint it uses a separate SCRAM password, has no owner membership and
may only write health records under the `grants.sql` policies; run that file on
the box (its header says how) when its grants change. It reads only health records
and the plan its run walks, and asks `ci_health_record_kind()` (which runs as the
owner) whether an id names another kind of record.

CI's capability-list check reads the plan as a third role, `ci_plan_read`
(ADR-0952): read-only, the plan's records and their history, under
`plan-read-grants.sql`. Run that file on the box when its grants change; the gate's
contract 7.7 runs the check's reads as a role granted exactly that file, so a
read the check gains cannot land without its grant.

Cloud sessions get an account of their own (ADR-1264 D1) in place of `storytree_library`:
`cloud-session-grants.sql` grants it, in the project's database, what a pool lane does there
through storytree's own writes. It reads every record and its history, writes, edits and retires
the kinds a lane writes (the plan, questions, friction, resteers, health and knowledge notes),
each keeping its kind, removes a live record only after its retirement is in the history, and
changes no history and no table; agent roles, a plugin's kinds and the numbering floor are not
granted. Library contracts 30.6 and 30.7 run that file as written. The account (LOGIN, its
password) is made apart, by a superuser, and the file run on the box as its header says. The
session-management databases a lane also writes have a file each, run the same way with the
project as `cloud_project`: `cloud-session-activity-grants.sql` (`storytree-activity`: its
project's lines, beats and transcripts, added and read, none changed or removed; contract 2.14)
and `cloud-session-trunks-grants.sql` (`storytree-trunks`: every trunk and machine name read,
and its project's trunk recorded and approved only on a machine no one has named, as a fresh
container is; contract 11.8). The fourth file, `cloud-session-leases-grants.sql`, lets a cloud
lane take the shared heavy-run hold through `leasesPool` (ADR-1264 D1; contract 1.16 runs the
file as written, with only its database and account names filled in). It grants `CONNECT` on
`storytree-leases`, `USAGE` on schema `public`, `SELECT` on `storytree_setup`, `SELECT`, `INSERT`,
`UPDATE` and `DELETE` on `lease_tickets`, and `USAGE` on `lease_tickets_ticket_seq`. The account
can therefore open the database, read which table definitions are applied, and take, inspect and
release a lease. `lease_moves` stays the owner's; the account neither owns the tables nor may act
as their owner, and the explicit `REVOKE CREATE ON SCHEMA public FROM PUBLIC` keeps table creation
refused on PostgreSQL versions before 15 as well as later ones. The file is safe to run again.
Run it on Mint from the repository root, over the local socket as the box's own account (which
may act as the database owner), with the cloud account named in `cloud_role`:

```sh
psql -X -v ON_ERROR_STOP=1 -d storytree-leases -v cloud_role=storytree_cloud \
  -f packages/library-host/src/cloud-session-leases-grants.sql
```

Without `cloud_role`, the first statement fails and nothing changes. The script then takes on the
database owner's role so the owner itself makes every grant. Its final query checks the result:
`may_connect`, `reads`, `uses_leases` and `uses_sequence` must be true; `uses_history`,
`may_act_as_owner` and `may_create` must be false. Until the cloud environment's `PGUSER` and
`PGPASSWORD` name it, cloud sessions still sign in as `storytree_library`.

The fifth file, `cloud-session-measure-readings-grants.sql`, lets a cloud lane read stored
measure readings, as `storytree code-measures story` does (contract 3.10 of Code measures runs
the file as written, with only its database, account and project names filled in). It grants
`CONNECT` on `storytree-measure-readings`, `USAGE` on schema `public` and `SELECT` on
`storytree_setup`, `measure_readings` and `measure_recordings`, and enables row-level security on
the last two, so the account reads only the rows of the project named in `cloud_project`. The
owner's account owns the tables and passes through. The account adds, changes and removes no row
and changes no table: it neither owns the tables nor may act as their owner, and the explicit
`REVOKE CREATE ON SCHEMA public FROM PUBLIC` refuses it table creation. The file is safe to run
again. Run it on Mint from the repository root, over the local socket as the box's own account,
and `study-role.mjs` again right after it, since a table row-secured after that script's last run
shows the study role no rows until it is:

```sh
psql -X -v ON_ERROR_STOP=1 -d storytree-measure-readings -v cloud_role=storytree_cloud \
  -v cloud_project=storytree -f packages/library-host/src/cloud-session-measure-readings-grants.sql
node packages/library-host/src/study-role.mjs --dry-run
node packages/library-host/src/study-role.mjs
```

Without `cloud_role` or `cloud_project`, the first statement fails and nothing changes. The file's
final query checks the result: `may_connect`, `reads` and `rls` must be true; `writes`,
`may_act_as_owner` and `may_create` must be false.

How much of the server both CI roles may hold is `ci-role-limits.sql`: connection
limits, a 60-second statement timeout, a 1 GB temporary-file limit, an idle-session
timeout, and no temporary tables for PUBLIC. Only a superuser may set some of
those, so it is kept out of the two grants files; its header says how to run it,
and it is run again when a database is added.

Passwords are generated on Mint, never supplied in argv or printed:

- `~/.storytree/library-host/postgres-password`: clients; 0600.
- `~/.storytree/library-host/ci-health-password`: CI; 0600.
- `~/.storytree/library-host/smoke-home`: isolated settings and a `postgres` key
  whose command reads the private client file. The real key store is untouched.

Backups use `pg_dump -Fc`, not the library's project snapshot. The project
snapshot covers records/history only; a server backup must also preserve
activity, trunks, schemas, indexes and sequences. The `storytree_storytree` dump
keeps the `public.embedding` table's schema but excludes its reproducible rows;
the existing meaning-search path embeds missing text again on the first search.
Row-count proofs leave that cache out on both sides, so an older manifest with
embedding counts still checks against a new cache-free restore. Each dump and
its remaining row counts share an exported repeatable-read snapshot. The box's own account,
a superuser, dumps as itself, so row-level security forced on the owner (library
contract 1.28) cannot fail the dump; any other account acts as the owner, with
`row_security` off so a policy that would hide rows is an error. Restores use
`--no-owner --no-acl --role=…`, mapping ownership to the destination owner, and
stop on the first SQL error.
See [PostgreSQL's dump documentation](https://www.postgresql.org/docs/16/app-pgdump.html)
and [restore options](https://www.postgresql.org/docs/16/app-pgrestore.html).

Smoke reads arcs and the plan through the isolated CLI, then creates, claims,
releases, reads over the tailnet hostname, and deletes a uniquely named project.
Its claim/release events remain under that throwaway project's name in the
activity database; it writes no project `storytree` records.

## Studies read as their own role

A study reads the library as `storytree_study`, a login role that can read the
`public` schema of every database `storytree_library` owns, row-secured tables
included, and is granted no write; other schemas are left out. `study-role.mjs`
makes it, signed in as `storytree_library` with the password in
`~/.storytree/library-host/postgres-password` over `127.0.0.1:5432`. It runs as
the box's account, with no sudo, the dry run first:

```sh
node packages/library-host/src/study-role.mjs --dry-run
node packages/library-host/src/study-role.mjs
```

Run it again after a database is added, or a table is newly row-secured (any
other table made later in a database already granted is read without a rerun). A
rerun keeps the saved password. The role's sign-in is the psql service
`storytree-study` in `~/.pg_service.conf` (0600; its other services are kept),
so a study signs in with no prompt:

```sh
PGSERVICE=storytree-study psql -w -X -d <database>
```

## Backup and restore proof

For a local fixture check independent of the live library (after provisioning), run
`node packages/library-host/src/verify-local.mjs --dry-run`, then the same command without
`--dry-run`. It creates and drops only two uniquely named local databases.

```sh
node packages/library-host/src/host.mjs backup --dry-run
node packages/library-host/src/host.mjs backup
# Repeat once for the second independent verified backup.
node packages/library-host/src/host.mjs backup
```

Every dump in a run must restore into a new scratch database and match its source
snapshot's per-table row counts, apart from the excluded `public.embedding`
cache, before **any** upload. The 00:00 UTC run carries all five databases (the
three 0.3 databases, `storytree-lag` and `storytree-quality`); the 06:00, 12:00
and 18:00 UTC runs carry the four core databases and skip `storytree-activity`.
The month's first 00:00 UTC run writes directly to
`backups/monthly/<UTC-compact-timestamp>-<id>`; every other Sunday 00:00 UTC run
writes directly to `backups/weekly/<UTC-compact-timestamp>-<id>`; every other
run writes directly to `backups/<UTC-compact-timestamp>-<id>`. Monthly wins when
month-start falls on a Sunday. A backup is never copied between tiers, so each
backup and its digest exists exactly once. Local dump directories remain flat
under `~/storytree-lanes/library-backups/`, whatever cloud tier is selected.
Every restore, here and in
the proof below, runs `pg_restore` and reads its counts as `storytree_library` over
`127.0.0.1` with the password in `~/.storytree/library-host/postgres-password`,
never as the superuser; the superuser only creates and drops the scratch database
around it. `pg_dump` and `pg_restore` are PostgreSQL 16's, called by absolute path
(`/usr/lib/postgresql/16/bin`). Scratch names are unique;
only databases marked as created by this increment may be dropped. No forced
disconnect or existing-database overwrite is used. A session advisory lock on
local Postgres serializes operations and releases automatically after a crash.

Uploads use only the explicitly checked Mint ADC credential, with a create-only
generation precondition. A manifest records sizes, SHA-256, source PostgreSQL
versions and row counts. A prefix without a manifest is incomplete; its digest
follows the manifest. A network failure may leave incomplete objects, which the
uploader cannot delete. Never treat those as a backup. Cloud Storage's three
lifecycle rules expire objects in incomplete frequent prefixes after 30 days,
weekly prefixes after 56 days and monthly prefixes after 365 days; no process on
the box deletes them. Successful runs delete only their own local dump files;
manifests and upload receipts stay under `~/storytree-lanes/library-backups/`.

### Bucket retention, owner only

A lane never runs these commands or changes the bucket. The owner runs them with
his own login to replace the lifecycle rules with the three tier rules above.
The update replaces lifecycle rules only; it does not change soft delete or IAM.
The describe command prints the result for his check.

```sh
PROJECT="$(gcloud config get-value project)"
cat > library-backup-lifecycle.json <<'JSON'
{
  "rule": [
    {"action":{"type":"Delete"},"condition":{"age":30,"matchesPrefix":["backups/2"]}},
    {"action":{"type":"Delete"},"condition":{"age":56,"matchesPrefix":["backups/weekly/"]}},
    {"action":{"type":"Delete"},"condition":{"age":365,"matchesPrefix":["backups/monthly/"]}}
  ]
}
JSON
gcloud storage buckets update "gs://$PROJECT-library-backups" --lifecycle-file=library-backup-lifecycle.json
gcloud storage buckets describe "gs://$PROJECT-library-backups" --format=json
rm library-backup-lifecycle.json
```

Copy the full prefix printed by a successful run. The only accepted locations are
`gs://<project>-library-backups/backups/<timestamp-id>` and the same prefix with
`backups/weekly/` or `backups/monthly/` in place of `backups/`. A restore takes
only a backup verified off the box: `--verified` names the verified list, a text file
the off-box check writes, one manifest SHA-256 and its tier-qualified path below
`backups/` opening each line (`#` lines are comments).

```sh
node packages/library-host/src/host.mjs restore-backup BACKUP-PREFIX --verified VERIFIED-LIST --dry-run
node packages/library-host/src/host.mjs restore-backup BACKUP-PREFIX --verified VERIFIED-LIST
```

Before it downloads any dump it refuses the prefix when its manifest's SHA-256 is not
on that list, when the timestamp in its name is in the future, or when any of its
objects was created before that time or more than two hours after it. The proof
then downloads every dump the manifest names (a backup from before
`storytree-lag` joined names three, one from before `storytree-quality` joined
names four), verifies sizes/hashes and restores each into its own scratch
database, checks its row counts, then drops it. The live library is never
touched. Downloaded proof dumps remain private on disk as recovery evidence.

## Verifying backups off the box

Each backup the box uploads carries `digest.json` beside its manifest, uploaded after it:
the next sequence number, the manifest's SHA-256 and a running SHA-256 over the previous
digest's, the backup's whole tier-qualified path below `backups/` and that hash. A frequent
digest names `<timestamp-id>`; a sparse one names `weekly/<timestamp-id>` or
`monthly/<timestamp-id>`. One sequence and hash chain crosses all three tiers, with one
digest for the one backup. The box keeps each digest it uploaded,
create-only, under `~/storytree-lanes/library-backups/digests/`, the last one holding the
seq and running hash the next extends. The digest sits inside its backup's prefix because
the box may write only under backups/; it expires with its backup's tier, and the off-box check
keeps the chain's anchor itself.

The session manager's process "Verifying the library backups from off the box" runs the
check on the laptop, with the owner's own gcloud login, from the repository root:

```sh
node --import tsx packages/library-host/src/verify-offbox.mjs [--project <cloud project id>] [--state <folder>] [--pg-restore <path>] [--restore]
```

It checks the chain from the last digest it verified (refusing a break, a gap, two digests
with one seq, or a chain that no longer passes through that digest), then the newest backup
across the frequent, weekly and monthly tiers by its manifest's creation time: its digest is
the chain's tip, names that tier-qualified path and its manifest's
hash, every core database's dump is in the bucket at the manifest's size (with
`storytree-activity` allowed to be absent), its objects were created in
the upload window after its name's time, and each dump is within 0.8 to 2 times the
previous backup's, selected across the same three tiers. The lower size bound yields only for the intentional transition
where the previous `storytree_storytree` manifest counts `public.embedding` rows
and the new one omits them. Then it records the manifest's hash and tier-qualified path in
the verified list `restore-backup --verified` takes. Once a week (or with `--restore`) it first downloads every dump, checks
its hash, restores each into its own database on a throwaway local server
(`packages/local-postgres`) with `pg_restore` (PostgreSQL 16 or later; `--pg-restore` names
it when it is not on the PATH), checks its row counts, and records the proof. Nothing is
recorded unless every check passes. The state folder (by default
`<home>/.storytree/0.3/library-backups`) holds `verified.txt`
(`<hash> <tier-qualified-backup> <time>` lines), `state.json` (the chain's tier-qualified
anchor and the last restore) and `restore-<timestamp-id>.json`; the proof JSON keeps the
full tier-qualified prefix while its filename uses only the basename.
A chain that no longer reaches the anchor (for example after a month unchecked, when its
digest has expired) is the owner's to judge: deleting `state.json` starts a new anchor.

## Every six hours

```sh
loginctl show-user "$USER" -p Linger
node packages/library-host/src/host.mjs install-timer --dry-run
node packages/library-host/src/host.mjs install-timer
systemctl --user list-timers storytree-library-backup.timer
```

Requires `Linger=yes`; otherwise the owner runs
`sudo loginctl enable-linger "$USER"`, or a separately reviewed cron installation
is needed. The persistent user timer runs at 00:00, 06:00, 12:00 and 18:00 UTC,
with at most 60 seconds' jitter, and catches a missed run after boot. The installer
bundles the reviewed script with its `pg` dependency (esbuild) into one `host.mjs`
in a private, versioned runtime folder outside the disposable worktree, so nothing a
backup runs resolves from any checkout's `node_modules`. The service's `PATH` is
`/usr/bin:/bin` alone; gcloud and the PostgreSQL clients are named by absolute path.
Output goes to `~/storytree-lanes/library-backups/timer.log`. Existing unit files are
refused.

When `host.mjs` changes, re-run `install-timer` as below so the timer runs the new
bundle (older runtime folders stay, as evidence of what ran). A runtime installed
before the bundling keeps running its old copy until this is done:

```sh
systemctl --user disable --now storytree-library-backup.timer
rm ~/.config/systemd/user/storytree-library-backup.service ~/.config/systemd/user/storytree-library-backup.timer
node packages/library-host/src/host.mjs install-timer
grep ExecStart ~/.config/systemd/user/storytree-library-backup.service
```

The **No library backup for 12 hours** Cloud Monitoring alert is the one for these
uploads. A restore/hash/count/upload failure exits nonzero; inspect the service
journal and timer log. A scratch left after power loss is evidence, not permission
to drop it without checking its ownership.

## Cloud sessions' HTTPS route (ADR-1512 D3, D4)

A Claude Code cloud session cannot reach port 5432 or the tailnet, so it reaches the library
over HTTPS instead: Cloudflare Access (a service token) and the owner's tunnel `mint-library`,
whose public hostname `library.storytree.dev` Cloudflare routes to `http://localhost:8080` on
the box. `cloud-route.sh` installs the box's half as two systemd services:

- `storytree-wsproxy`: Neon's wsproxy (Postgres over WebSocket), listening on 127.0.0.1:8080
  (metrics on 127.0.0.1:2112), allowed to reach only 127.0.0.1:5432, as a dynamic unprivileged
  user that systemd also forbids any address but loopback.
- `storytree-cloudflared`: cloudflared running the tunnel, its token read from
  `/etc/storytree/cloudflared-mint-library.token` (root:root, 600) through systemd's
  credentials, so it is never on a command line, in a unit file or printed.

Both versions are pinned. cloudflared is Cloudflare's .deb, checked against its published
SHA-256. wsproxy has no releases, so the script builds a pinned commit with a pinned, checked Go,
its modules checked against its `go.sum`; the build is reproducible, so the binary's own SHA-256
is pinned too and a build that differs is refused. It changes nothing in pg_hba or Postgres:
wsproxy arrives from 127.0.0.1, which pg_hba already admits with a password, and the script
stops if that line is missing. A tunnel connection therefore looks like a local client to
Postgres; what gates it is Access's service token and the role's password.

The owner runs it (ADR-1512 D4; no lane does), from PowerShell on the laptop. First the token,
from GCP Secret Manager into a private file in his home on the box:

```powershell
gcloud secrets versions access latest --secret=cloudflare-mint-library --project=635716509357 | ssh mint 'umask 077; cat > ~/cloudflared-token.tmp'
```

Run the real run straight after: until it moves the token into place, any process of his account
on the box could read that file (delete it with `ssh mint 'rm ~/cloudflared-token.tmp'` if the run
stops early). Then the script from `main`, its dry run (no sudo), and the real run. The real run
first copies the script into root's own folder and checks that copy against the SHA-256 recorded in
`REVIEW.md` (read it on GitHub, not on the box), so nothing his account runs on the box can change
what root runs; the run moves the token into place and deletes the temporary file:

```powershell
ssh mint 'git -C ~/code/storytree03 fetch -q origin main && git -C ~/code/storytree03 show origin/main:packages/library-host/src/cloud-route.sh > ~/cloud-route.sh'
ssh mint 'bash ~/cloud-route.sh --dry-run --install-token ~/cloudflared-token.tmp'
ssh -t mint 'sudo install -m 700 ~/cloud-route.sh /root/cloud-route.sh && sudo sha256sum /root/cloud-route.sh | grep ^6be3b0305c4161c2ad27307eca89ec63f014c34231dd2c7b96863e18a17cdfef && sudo bash /root/cloud-route.sh --install-token ~/cloudflared-token.tmp'
ssh -t mint 'sudo bash /root/cloud-route.sh --review'
```

If the `grep` prints nothing, the copy is not the reviewed script, and nothing runs. The review is
run from root's checked copy too, so nothing on the box can fake its report.

`cloud-route.sh` still names its old path, `infra/library-host`, in the text it installs, kept so
its approved hash holds; the next reviewed change to it updates that.

`--review` changes nothing and needs no sudo (sudo only lets it read root's copy): it reports the installed versions against the
pins, the services and the user they run as, every listener on 8080, 2112 and 20241, wsproxy's
allow-list and what it answers for 127.0.0.1:5432 and for 127.0.0.1:22, what
`https://library.storytree.dev` answers a request with no service token (Access's 302, 401 or 403;
anything else is a warning), and whether every pg_hba rule covering 127.0.0.1 asks for a password.
Rerunning the real run is safe: what already matches is left alone. To move to new versions,
change a pin together with its hash and have the script reviewed again.

### A cloud session on the route

The path, end to end: a Claude Code cloud session's `pg` client (packages/library, a `wss://`
address) → the container's agent proxy (`HTTPS_PROXY`, which lets only the environment's allowed
domains through) → Cloudflare Access at `library.storytree.dev`, which wants the service token's
two headers → the tunnel `mint-library` → `http://localhost:8080` on the box (wsproxy) →
Postgres on 127.0.0.1:5432, as `storytree_library` with its password.

Where each secret lives:

| Secret | In the cloud environment | Master copy | On the box |
| --- | --- | --- | --- |
| Access service token `cloud-sessions` (id and secret) | `CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET` | GCP Secret Manager, project 635716509357 | — |
| `storytree_library`'s password | `PGPASSWORD` | GCP Secret Manager, project 635716509357 | — |
| The tunnel's token | — | Secret Manager `cloudflare-mint-library` | `/etc/storytree/cloudflared-mint-library.token` |

The cloud environment (claude.ai, the storytree environment's settings) also lists
`library.storytree.dev` in its **Allowed domains**: without it the agent proxy refuses the
connection before Cloudflare sees it. The library reads the password from `PGPASSWORD` when no
`postgres` key is saved, and the Access headers from `CF_ACCESS_CLIENT_ID` and
`CF_ACCESS_CLIENT_SECRET` when no `cf-access-client-id` / `cf-access-client-secret` keys are saved,
so a cloud session saves no keys at all.

A fresh container needs nothing by hand. Every cloud session starts with no storytree settings,
so the session-start hook (`packages/base-dev-loop/src/provision-worktree.mjs`, base dev loop contract 3.6), when
`CLAUDE_CODE_REMOTE=true` and `CF_ACCESS_CLIENT_ID` is set, installs with
`ONNXRUNTIME_NODE_INSTALL=skip` (the agent proxy cuts off onnxruntime's download, and the failed
install also timed out the MCP server's start), then runs
`storytree settings set library postgres wss://storytree_library@library.storytree.dev/postgres`
(with the environment's `PGUSER` as the user in place of `storytree_library` when it is set, or the
environment's `STORYTREE_LIBRARY_ADDRESS` in place of the whole address, when set) and `storytree doctor --join storytree`.
Each container is a new machine to the library, so each joins as its own. To do it by hand:

```sh
ONNXRUNTIME_NODE_INSTALL=skip pnpm install
pnpm storytree settings set library postgres wss://storytree_library@library.storytree.dev/postgres
pnpm storytree doctor --join storytree
pnpm storytree arc list
```

The tunnel's published route must be **HTTP**, `http://localhost:8080`, never HTTPS: wsproxy speaks
plain HTTP on loopback, and an HTTPS origin makes cloudflared fail its TLS handshake ("first record
does not look like a TLS handshake"), which every client sees as Cloudflare's 502. Reading the
statuses from a cloud session: 403 (or a redirect to a login page) without the token, or 401 with
a wrong secret, is Access refusing; 502 or 530 past Access is the tunnel or the box (cloudflared
down, or the route's origin wrong); a WebSocket error after that is wsproxy or Postgres.

**Rotating the service token.** It expires about **2027-10-20**. Before then: in Cloudflare Zero
Trust, Access → Service Auth, make a new service token; add it to the `cloud-sessions token` policy
of the `storytree library` application; put its id and secret into Secret Manager (new versions)
and into the cloud environment's `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET`; check from a
new cloud session that `pnpm storytree arc list` reads; then revoke the old token. The password
rotates the same way: Postgres first (`ALTER ROLE storytree_library PASSWORD …` on the box), then
Secret Manager and `PGPASSWORD`.

**Turning the route off.** Stop the box's half: `ssh -t mint 'sudo systemctl disable --now
storytree-cloudflared'` (and `storytree-wsproxy` as well to close the loopback listener). Cloud
sessions then get 502/530 past Access and reach nothing; the laptop, CI and Mint lanes are
untouched, since they reach Postgres over Tailscale or loopback and never through this route. For
a harder stop, revoke the service token in Access, or remove the public hostname from the tunnel.
`sudo systemctl enable --now storytree-wsproxy storytree-cloudflared` turns it back on.

## The box's firewall

`firewall.sh` switches on ufw, the box's firewall: every incoming connection is refused except
SSH (22) and Postgres (5432) arriving over Tailscale (`tailscale0`), for IPv4 and IPv6 alike
(it sets `IPV6=yes` in `/etc/default/ufw`). Outgoing traffic, loopback (the box's own clients,
the cloud route's wsproxy and cloudflared) and replies to the box's own connections still pass,
so the laptop, CI, the Mint lanes and the cloud sessions reach the library as before. Postgres
itself is unchanged and still listens on every interface; the firewall is what stops the home
network reaching it. `--lan-ssh 192.168.1.0/24` (your home network's range) also lets SSH in from
the LAN, as a way back in should Tailscale be down. The script stops, changing nothing, when there
is no `tailscale0` interface. Rerunning it changes nothing more.

The owner runs it (no lane does), over Tailscale (`ssh mint`), from `main`. First the dry run, which
needs no sudo and prints every rule it would set:

```sh
ssh mint 'git -C ~/code/storytree03 fetch -q origin main && git -C ~/code/storytree03 show origin/main:packages/library-host/src/firewall.sh > ~/firewall.sh'
ssh mint 'bash ~/firewall.sh --dry-run'
```

Then the real run, which prints `ufw status verbose` when it is done:

```sh
ssh -t mint 'sudo bash ~/firewall.sh'
```

Then reboot once, and check that everything comes back by itself:

```sh
ssh -t mint 'sudo reboot'
ssh -t mint 'sudo ufw status verbose'   # Status: active; Default: deny (incoming), allow (outgoing);
                                        # 22/tcp and 5432/tcp ALLOW IN on tailscale0, each with a (v6) twin
ssh mint 'systemctl --user is-active storytree-host'   # active: the library's host, the pool and the watcher
pnpm storytree arc list                 # from the laptop: the library answers over Tailscale
```

Last, from outside the home network (a phone's hotspot on the laptop, with Tailscale switched
off), probe the home's public address on 5432: it must not answer. In PowerShell,
`Test-NetConnection <public address> -Port 5432` reports `TcpTestSucceeded : False`.

Should something not come back, `sudo ufw disable` (from the box's own keyboard, or over the LAN
when `--lan-ssh` was given) turns the firewall off again and leaves its rules for the next try.
