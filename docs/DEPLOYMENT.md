# Deployment and publication

The service requires one long-running Node process, a reachable PostgreSQL database
and an HTTPS endpoint that supports streamed responses. Deploy the API, MCP tools,
Genie message handler and simulator together. Keep one replica while chat state is in memory.

## Free Render deployment

Use render.yaml from main with the existing migrated Neon database. Only a free
Node web service is declared. Supply DATABASE_URL as a private Render variable
and verify the plan is Free before applying. Do not deploy a second service if
one already exists. Automatic deploys are off. The build compiles the backend,
and startup runs the simulator and API without reseeding the database.
Use /readyz for readiness and /healthz for liveness. For a cold instance,
wait for readiness before running the MCP check. Do not store credentials in Git.

## Build and release

1. Configure Node 22 or 24 and pnpm 10. Keep the project root as the working directory.
2. Set DATABASE_URL in the host's secret store. Use a dedicated demo database. Configure
   HOST as `0.0.0.0` and use the port provided by the host. Leave model variables empty
   for the evaluated local-rules configuration.
3. Run `pnpm install --frozen-lockfile --prod=false` and `pnpm run build`. Keep dist/,
   node_modules/ and the generated Prisma client together on the target platform.
   The backend runtime requires no public/ directory. Keep the source checkout available
   to the migration and seed jobs.
4. Apply committed migrations with `pnpm run db:deploy`. Run `pnpm run db:seed` once on
   a new demo database. It updates existing source IDs. The configured Neon catalog was
   verified with 120 restaurants and 3,000 dishes.
5. Run `pnpm start`. Use /healthz for liveness and /readyz for catalog readiness.
   Readiness returns 503 on database failure or insufficient catalog counts.
6. Forward Authorization, Accept and Content-Type to /mcp. Disable response buffering
   on /api/genie. Use an exact MCP_ALLOWED_ORIGIN only for an approved client sending
   an Origin header. Browser cross-origin preflight support is not implemented.
7. Apply ingress quotas to the unauthenticated evaluation endpoint and monitor
   database growth. Fastify limits are process-local. Check proxy behavior before a
   shared evaluation so unrelated users do not exhaust the same IP quota.

## Remote acceptance

Replace the example host in the README token instructions with the deployed HTTPS host.
Verify a fresh token reads only its own profile. With Inspector, list eight tools at /mcp,
add D0001 as a Bengaluru vegetarian with a ₹500 budget and preview. Confirm once,
then check that replay fails. Verify an invalid bearer gets 401. Verify GET / returns JSON 404.
Check authenticated POST /api/genie for streamed NDJSON. Record the public URL and Git commit.

If a release fails, restore the last working service build. Review migration compatibility
before reverting application versions. Back up the database before schema changes.

## Public repository

Use a public GitHub repository created strictly after brief unlock. Verify the repository
owner, dataset publication rights, Git author email visibility and staged file list.
An existing public repository qualifies on timing only if its creation timestamp
is later than the official unlock. A local commit date cannot establish this.
Use an unauthenticated check with the owner, repository name and official unlock
time including UTC offset. Save the resulting URL and timestamps as evidence.

```powershell
$repo = Read-Host 'GitHub owner/repository'
if ($repo -notmatch '^[a-zA-Z0-9-]+/[a-zA-Z0-9_.-]+$') { throw 'Expected owner/repository' }
$stamp = Read-Host 'Brief unlock in ISO 8601 with Z or a signed offset'
if ($stamp -notmatch 'T.*(Z|[+-]\d\d:\d\d)$') { throw 'Include date, time and timezone' }
$unlock = [DateTimeOffset]::Parse($stamp)
$metadata = Invoke-RestMethod -Uri "https://api.github.com/repos/$repo" -ErrorAction Stop
$created = [DateTimeOffset]$metadata.created_at
if ($metadata.private -ne $false -or $metadata.visibility -ne 'public') { throw 'Public visibility unverified' }
if ($created -le $unlock) { throw 'Repository creation is not after unlock' }
[pscustomobject]@{ Repo=$metadata.html_url; Visibility=$metadata.visibility; CreatedUtc=$created.UtcDateTime; UnlockUtc=$unlock.UtcDateTime }
```

Keep the repository main branch history. Never force-push the release.
