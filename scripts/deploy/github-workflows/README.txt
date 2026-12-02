# Copy the workflows you use into .github/workflows/ (the remote file tool cannot write there):
#   copy scripts\deploy\github-workflows\<file>.yml .github\workflows\
#
# Azure (current hosting, see docs/13-hosting-runbook.md):
#   ci.yml             — tests and builds on every push; also called by azure-release.yml
#   azure-release.yml  — releases to Azure after your approval (set up with scripts/azure/setup-github-oidc.ps1)
#
# Supabase hosting only (not used on Azure — the database there is private, and Azure keeps 14 days of
# geo-redundant backups itself; do NOT copy these for Azure):
#   deploy-db.yml      — migrations from GitHub (secret MIGRATION_DATABASE_URL)
#   backup.yml         — nightly encrypted pg_dump (secret BACKUP_DATABASE_URL, BACKUP_PASSPHRASE)
