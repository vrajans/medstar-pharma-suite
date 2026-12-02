// MedStar Pharma Suite on Azure — one resource group per environment (prod, staging…).
// Deploy with scripts/azure/deploy.ps1 (it creates the group, prompts for secrets and builds the images).
//
//   Internet ──HTTPS──▶ web (Container App, public) ──▶ api (Container App, internal only)
//                                                         │ managed identity (no keys)
//                          ┌──────────────────────────────┼──────────────────────────┐
//                   PostgreSQL Flexible            Blob Storage              Key Vault (secrets)
//                   (private endpoint only)        (private container)
//
// Everything stays in India: primary region Central India (Pune); database geo-backups go to the paired
// region South India (Chennai). Logs are kept 180 days (CERT-In directions).

targetScope = 'resourceGroup'

@description('Short name used in resource names.')
@minLength(3)
@maxLength(10)
param prefix string = 'medstar'

@description('prod, staging, dev…')
param envName string = 'prod'

@description('Azure region. Central India (Pune) has availability zones; South India (Chennai) does not.')
param location string = resourceGroup().location

@description('Deploy the container apps. False on the very first run (images are not built yet).')
param deployApps bool = true

@description('Image tag pushed to the registry by the deploy script (usually the git commit).')
param imageTag string = 'latest'

@description('PostgreSQL administrator login (owner of the schema; used only by the migration job).')
param pgAdminLogin string = 'medstaradmin'

@secure()
@description('PostgreSQL administrator password (24+ characters, letters and digits only).')
param pgAdminPassword string

@secure()
@description('Password of medstar_app, the API\'s own database login (24+ characters, letters and digits only).')
param apiDbPassword string

@secure()
@description('APP_SECRET for the API: 40+ random characters.')
param appSecret string

@description('PostgreSQL compute. Standard_B1ms is in the Azure free account for 12 months; Standard_B2s when branches grow; GP_Standard_D2ds_v5 (General Purpose) for online orders.')
param pgSku string = 'Standard_B1ms'

@allowed(['Burstable', 'GeneralPurpose', 'MemoryOptimized'])
param pgTier string = 'Burstable'

@description('Disk size in GB (32 is in the free account).')
param pgStorageGb int = 32

@description('Copy database backups to the paired region (South India). Can only be chosen when the server is created.')
param pgGeoBackup bool = true

@allowed(['Disabled', 'ZoneRedundant', 'SameZone'])
@description('Standby server. Not available on Burstable; use ZoneRedundant with General Purpose.')
param pgHighAvailability string = 'Disabled'

@description('Your own web address for the app, e.g. app.yourpharmacy.in. Empty until DNS is ready (see scripts/azure/bind-domain.ps1).')
param customDomain string = ''

@description('True once the managed certificate for customDomain has been issued (second run of bind-domain.ps1).')
param customDomainCertReady bool = false

@allowed(['console', 'smtp'])
param mailDriver string = 'console'

@secure()
@description('smtp(s)://user:pass@host:port — only when mailDriver is smtp.')
param smtpUrl string = ''

param mailFrom string = 'MedStar <no-reply@medstar.local>'

@description('Allow new pharmacies to sign up on their own. Staff invited by a pharmacy can always sign up.')
param allowSignup bool = false

@description('Minimum running copies of each app. 1 keeps the counter fast (no cold start).')
param minReplicas int = 1
param maxReplicas int = 5

@description('Object id of the person running the deploy (filled in by deploy.ps1): may read/write vault secrets and files, needed for the move script.')
param deployerObjectId string = ''

param tags object = { app: 'medstar-pharma-suite', env: envName }

var suffix = take(uniqueString(resourceGroup().id), 8)
var names = {
  logs: 'log-${prefix}-${envName}'
  vnet: 'vnet-${prefix}-${envName}'
  identity: 'id-${prefix}-${envName}-apps'
  acr: toLower('acr${prefix}${envName}${suffix}')
  kv: 'kv-${take(prefix, 6)}-${take(envName, 4)}-${suffix}'
  storage: toLower(take('st${prefix}${envName}${suffix}', 24))
  pg: 'pg-${prefix}-${envName}-${suffix}'
  cae: 'cae-${prefix}-${envName}'
  api: '${prefix}-api'
  web: '${prefix}-web'
  migrate: '${prefix}-migrate'
}
var filesContainer = 'medstar-files'
var dbName = 'medstar'

// ───────────── logs (180 days, CERT-In) ─────────────
resource logs 'Microsoft.OperationalInsights/workspaces@2023-09-01' = {
  name: names.logs
  location: location
  tags: tags
  properties: {
    sku: { name: 'PerGB2018' }
    retentionInDays: 180
    workspaceCapping: { dailyQuotaGb: 2 } // stops a runaway log loop from becoming a bill
  }
}

// ───────────── network ─────────────
resource vnet 'Microsoft.Network/virtualNetworks@2024-05-01' = {
  name: names.vnet
  location: location
  tags: tags
  properties: {
    addressSpace: { addressPrefixes: ['10.40.0.0/16'] }
    subnets: [
      {
        name: 'apps'
        properties: {
          addressPrefix: '10.40.0.0/23'
          delegations: [{ name: 'apps', properties: { serviceName: 'Microsoft.App/environments' } }]
        }
      }
      {
        name: 'private-endpoints'
        properties: { addressPrefix: '10.40.2.0/27' }
      }
    ]
  }
}
var appsSubnetId = '${vnet.id}/subnets/apps'
var peSubnetId = '${vnet.id}/subnets/private-endpoints'

// ───────────── identity used by the apps (registry pull, Key Vault, Blob) ─────────────
resource appsIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: names.identity
  location: location
  tags: tags
}

// ───────────── container registry ─────────────
resource acr 'Microsoft.ContainerRegistry/registries@2023-07-01' = {
  name: names.acr
  location: location
  tags: tags
  sku: { name: 'Basic' }
  properties: { adminUserEnabled: false }
}

// ───────────── PostgreSQL (private endpoint only) ─────────────
resource pg 'Microsoft.DBforPostgreSQL/flexibleServers@2024-08-01' = {
  name: names.pg
  location: location
  tags: tags
  sku: { name: pgSku, tier: pgTier }
  properties: {
    version: '16'
    administratorLogin: pgAdminLogin
    administratorLoginPassword: pgAdminPassword
    authConfig: { activeDirectoryAuth: 'Disabled', passwordAuth: 'Enabled' }
    storage: { storageSizeGB: pgStorageGb, autoGrow: 'Enabled' }
    backup: { backupRetentionDays: 14, geoRedundantBackup: pgGeoBackup ? 'Enabled' : 'Disabled' }
    highAvailability: { mode: pgHighAvailability }
    network: { publicNetworkAccess: 'Disabled' }
    // Sunday 02:00 IST
    maintenanceWindow: { customWindow: 'Enabled', dayOfWeek: 0, startHour: 20, startMinute: 30 }
  }
}

resource pgDb 'Microsoft.DBforPostgreSQL/flexibleServers/databases@2024-08-01' = {
  parent: pg
  name: dbName
  properties: { charset: 'UTF8', collation: 'en_US.utf8' }
}

// Extensions the migrations use must be allow-listed on Azure.
resource pgExtensions 'Microsoft.DBforPostgreSQL/flexibleServers/configurations@2024-08-01' = {
  parent: pg
  name: 'azure.extensions'
  properties: { value: 'PGCRYPTO,PG_TRGM', source: 'user-overridden' }
  dependsOn: [pgDb]
}

resource pgLogConnections 'Microsoft.DBforPostgreSQL/flexibleServers/configurations@2024-08-01' = {
  parent: pg
  name: 'log_connections'
  properties: { value: 'on', source: 'user-overridden' }
  dependsOn: [pgExtensions]
}

resource pgDns 'Microsoft.Network/privateDnsZones@2024-06-01' = {
  name: 'privatelink.postgres.database.azure.com'
  location: 'global'
  tags: tags
}

resource pgDnsLink 'Microsoft.Network/privateDnsZones/virtualNetworkLinks@2024-06-01' = {
  parent: pgDns
  name: '${names.vnet}-link'
  location: 'global'
  properties: { virtualNetwork: { id: vnet.id }, registrationEnabled: false }
}

resource pgPe 'Microsoft.Network/privateEndpoints@2024-05-01' = {
  name: 'pe-${names.pg}'
  location: location
  tags: tags
  properties: {
    subnet: { id: peSubnetId }
    privateLinkServiceConnections: [
      { name: 'postgres', properties: { privateLinkServiceId: pg.id, groupIds: ['postgresqlServer'] } }
    ]
  }
}

resource pgPeDns 'Microsoft.Network/privateEndpoints/privateDnsZoneGroups@2024-05-01' = {
  parent: pgPe
  name: 'default'
  properties: { privateDnsZoneConfigs: [{ name: 'postgres', properties: { privateDnsZoneId: pgDns.id } }] }
}

resource pgDiag 'Microsoft.Insights/diagnosticSettings@2021-05-01-preview' = {
  scope: pg
  name: 'to-log-analytics'
  properties: {
    workspaceId: logs.id
    logs: [{ category: 'PostgreSQLLogs', enabled: true }]
  }
}

// ───────────── Blob storage (prescriptions, bill photos) ─────────────
resource storage 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: names.storage
  location: location
  tags: tags
  kind: 'StorageV2'
  sku: { name: 'Standard_ZRS' }
  properties: {
    minimumTlsVersion: 'TLS1_2'
    supportsHttpsTrafficOnly: true
    allowBlobPublicAccess: false
    allowSharedKeyAccess: false // identity only; no account keys to leak
    defaultToOAuthAuthentication: true
    accessTier: 'Hot'
  }
}

resource blobService 'Microsoft.Storage/storageAccounts/blobServices@2023-05-01' = {
  parent: storage
  name: 'default'
  properties: {
    deleteRetentionPolicy: { enabled: true, days: 30 }
    containerDeleteRetentionPolicy: { enabled: true, days: 30 }
    isVersioningEnabled: true
  }
}

resource filesContainerRes 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-05-01' = {
  parent: blobService
  name: filesContainer
  properties: { publicAccess: 'None' }
}

// ───────────── Key Vault ─────────────
resource kv 'Microsoft.KeyVault/vaults@2023-07-01' = {
  name: names.kv
  location: location
  tags: tags
  properties: {
    tenantId: subscription().tenantId
    sku: { family: 'A', name: 'standard' }
    enableRbacAuthorization: true
    enableSoftDelete: true
    softDeleteRetentionInDays: 90
    enablePurgeProtection: true
  }
}

var apiDbUrl = 'postgresql://medstar_app:${apiDbPassword}@${pg.properties.fullyQualifiedDomainName}:5432/${dbName}'
var adminDbUrl = 'postgresql://${pgAdminLogin}:${pgAdminPassword}@${pg.properties.fullyQualifiedDomainName}:5432/${dbName}'

resource secDbUrl 'Microsoft.KeyVault/vaults/secrets@2023-07-01' = {
  parent: kv
  name: 'database-url'
  properties: { value: apiDbUrl }
}
resource secAdminUrl 'Microsoft.KeyVault/vaults/secrets@2023-07-01' = {
  parent: kv
  name: 'migration-database-url'
  properties: { value: adminDbUrl }
}
resource secApiDbPw 'Microsoft.KeyVault/vaults/secrets@2023-07-01' = {
  parent: kv
  name: 'api-db-password'
  properties: { value: apiDbPassword }
}
resource secAppSecret 'Microsoft.KeyVault/vaults/secrets@2023-07-01' = {
  parent: kv
  name: 'app-secret'
  properties: { value: appSecret }
}
resource secSmtp 'Microsoft.KeyVault/vaults/secrets@2023-07-01' = {
  parent: kv
  name: 'smtp-url'
  properties: { value: empty(smtpUrl) ? 'unused' : smtpUrl }
}

// ───────────── role assignments for the apps' identity ─────────────
var roles = {
  acrPull: '7f951dda-4ed3-4680-a7ca-43fe172d538d'
  kvSecretsUser: '4633458b-17de-408a-b874-0445c86b69e6'
  blobContributor: 'ba92f5b4-2d11-453d-a403-e96b0029c9fe'
  kvSecretsOfficer: 'b86a8fe4-44ce-4948-aee5-eccb2c155cd7'
}
resource raDeployerKv 'Microsoft.Authorization/roleAssignments@2022-04-01' = if (!empty(deployerObjectId)) {
  scope: kv
  name: guid(kv.id, deployerObjectId, roles.kvSecretsOfficer)
  properties: { principalId: deployerObjectId, principalType: 'User', roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.kvSecretsOfficer) }
}
resource raDeployerBlob 'Microsoft.Authorization/roleAssignments@2022-04-01' = if (!empty(deployerObjectId)) {
  scope: storage
  name: guid(storage.id, deployerObjectId, roles.blobContributor)
  properties: { principalId: deployerObjectId, principalType: 'User', roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.blobContributor) }
}
resource raAcr 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: acr
  name: guid(acr.id, appsIdentity.id, roles.acrPull)
  properties: { principalId: appsIdentity.properties.principalId, principalType: 'ServicePrincipal', roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.acrPull) }
}
resource raKv 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: kv
  name: guid(kv.id, appsIdentity.id, roles.kvSecretsUser)
  properties: { principalId: appsIdentity.properties.principalId, principalType: 'ServicePrincipal', roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.kvSecretsUser) }
}
resource raBlob 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: storage
  name: guid(storage.id, appsIdentity.id, roles.blobContributor)
  properties: { principalId: appsIdentity.properties.principalId, principalType: 'ServicePrincipal', roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.blobContributor) }
}

// ───────────── Container Apps environment ─────────────
resource cae 'Microsoft.App/managedEnvironments@2024-03-01' = {
  name: names.cae
  location: location
  tags: tags
  properties: {
    appLogsConfiguration: {
      destination: 'log-analytics'
      logAnalyticsConfiguration: { customerId: logs.properties.customerId, sharedKey: logs.listKeys().primarySharedKey }
    }
    vnetConfiguration: { infrastructureSubnetId: appsSubnetId, internal: false }
    workloadProfiles: [{ name: 'Consumption', workloadProfileType: 'Consumption' }]
    zoneRedundant: false
  }
}

var webDefaultOrigin = 'https://${names.web}.${cae.properties.defaultDomain}'
var webOrigins = empty(customDomain) ? webDefaultOrigin : '${webDefaultOrigin},https://${customDomain}'
var apiImage = '${acr.properties.loginServer}/medstar-api:${imageTag}'
var webImage = '${acr.properties.loginServer}/medstar-web:${imageTag}'
// Internal-only address of the API inside the environment (the web app calls it server-side).
var apiInternalUrl = 'https://${names.api}.internal.${cae.properties.defaultDomain}'

resource api 'Microsoft.App/containerApps@2024-03-01' = if (deployApps) {
  name: names.api
  location: location
  tags: tags
  identity: { type: 'UserAssigned', userAssignedIdentities: { '${appsIdentity.id}': {} } }
  properties: {
    environmentId: cae.id
    workloadProfileName: 'Consumption'
    configuration: {
      activeRevisionsMode: 'Single'
      ingress: { external: false, targetPort: 8080, transport: 'auto', allowInsecure: false }
      registries: [{ server: acr.properties.loginServer, identity: appsIdentity.id }]
      secrets: [for sec in ['database-url', 'app-secret', 'smtp-url']: { name: sec, keyVaultUrl: '${kv.properties.vaultUri}secrets/${sec}', identity: appsIdentity.id }]
    }
    template: {
      containers: [
        {
          name: 'api'
          image: apiImage
          resources: { cpu: json('0.5'), memory: '1Gi' }
          env: [
            { name: 'NODE_ENV', value: 'production' }
            { name: 'PORT', value: '8080' }
            { name: 'DATABASE_URL', secretRef: 'database-url' }
            { name: 'DATABASE_SSL', value: 'require' }
            { name: 'APP_SECRET', secretRef: 'app-secret' }
            { name: 'WEB_ORIGINS', value: webOrigins }
            { name: 'TRUST_PROXY', value: 'true' }
            { name: 'AUTH_ALLOW_SIGNUP', value: string(allowSignup) }
            { name: 'MAIL_DRIVER', value: mailDriver }
            { name: 'SMTP_URL', secretRef: 'smtp-url' }
            { name: 'MAIL_FROM', value: mailFrom }
            { name: 'SMS_DRIVER', value: 'none' }
            { name: 'STORAGE_DRIVER', value: 'azure' }
            { name: 'AZURE_STORAGE_ACCOUNT_URL', value: storage.properties.primaryEndpoints.blob }
            { name: 'AZURE_STORAGE_CONTAINER', value: filesContainer }
            { name: 'AZURE_CLIENT_ID', value: appsIdentity.properties.clientId }
          ]
          probes: [
            { type: 'Liveness', httpGet: { path: '/health', port: 8080 }, periodSeconds: 30, failureThreshold: 3 }
            { type: 'Readiness', httpGet: { path: '/health', port: 8080 }, periodSeconds: 10, failureThreshold: 3 }
          ]
        }
      ]
      scale: {
        minReplicas: minReplicas
        maxReplicas: maxReplicas
        rules: [{ name: 'http', http: { metadata: { concurrentRequests: '50' } } }]
      }
    }
  }
  dependsOn: [raAcr, raKv, raBlob, secDbUrl, secAppSecret, secSmtp, pgPeDns, filesContainerRes]
}

resource managedCert 'Microsoft.App/managedEnvironments/managedCertificates@2024-03-01' = if (deployApps && !empty(customDomain)) {
  parent: cae
  name: 'cert-${replace(customDomain, '.', '-')}'
  location: location
  properties: { subjectName: customDomain, domainControlValidation: 'CNAME' }
  dependsOn: [web]
}

resource web 'Microsoft.App/containerApps@2024-03-01' = if (deployApps) {
  name: names.web
  location: location
  tags: tags
  identity: { type: 'UserAssigned', userAssignedIdentities: { '${appsIdentity.id}': {} } }
  properties: {
    environmentId: cae.id
    workloadProfileName: 'Consumption'
    configuration: {
      activeRevisionsMode: 'Single'
      ingress: {
        external: true
        targetPort: 3000
        transport: 'auto'
        allowInsecure: false
        customDomains: empty(customDomain) ? [] : [
          customDomainCertReady
            ? { name: customDomain, bindingType: 'SniEnabled', certificateId: '${cae.id}/managedCertificates/cert-${replace(customDomain, '.', '-')}' }
            : { name: customDomain, bindingType: 'Disabled' }
        ]
      }
      registries: [{ server: acr.properties.loginServer, identity: appsIdentity.id }]
    }
    template: {
      containers: [
        {
          name: 'web'
          image: webImage
          resources: { cpu: json('0.5'), memory: '1Gi' }
          env: [
            { name: 'NODE_ENV', value: 'production' }
            { name: 'PORT', value: '3000' }
            { name: 'API_URL', value: apiInternalUrl }
          ]
          probes: [
            { type: 'Liveness', httpGet: { path: '/login', port: 3000 }, periodSeconds: 30, failureThreshold: 3 }
            { type: 'Readiness', httpGet: { path: '/login', port: 3000 }, periodSeconds: 10, failureThreshold: 3 }
          ]
        }
      ]
      scale: {
        minReplicas: minReplicas
        maxReplicas: maxReplicas
        rules: [{ name: 'http', http: { metadata: { concurrentRequests: '50' } } }]
      }
    }
  }
  dependsOn: [raAcr, api]
}

// Runs the database migrations (manually started by the deploy script before each release).
resource migrateJob 'Microsoft.App/jobs@2024-03-01' = if (deployApps) {
  name: names.migrate
  location: location
  tags: tags
  identity: { type: 'UserAssigned', userAssignedIdentities: { '${appsIdentity.id}': {} } }
  properties: {
    environmentId: cae.id
    workloadProfileName: 'Consumption'
    configuration: {
      triggerType: 'Manual'
      replicaTimeout: 900
      replicaRetryLimit: 0
      manualTriggerConfig: { parallelism: 1, replicaCompletionCount: 1 }
      registries: [{ server: acr.properties.loginServer, identity: appsIdentity.id }]
      secrets: [for sec in ['migration-database-url', 'api-db-password']: { name: sec, keyVaultUrl: '${kv.properties.vaultUri}secrets/${sec}', identity: appsIdentity.id }]
    }
    template: {
      containers: [
        {
          name: 'migrate'
          image: apiImage
          command: ['node', 'dist/migrate.mjs']
          resources: { cpu: json('0.5'), memory: '1Gi' }
          env: [
            { name: 'NODE_ENV', value: 'production' }
            { name: 'MIGRATION_DATABASE_URL', secretRef: 'migration-database-url' }
            { name: 'DATABASE_SSL', value: 'require' }
            { name: 'MIGRATIONS_DIR', value: '/app/migrations' }
            { name: 'BOOTSTRAP_SQL', value: '/app/db/bootstrap/plain-postgres.sql' }
            { name: 'API_DB_USER', value: 'medstar_app' }
            { name: 'API_DB_PASSWORD', secretRef: 'api-db-password' }
          ]
        }
      ]
    }
  }
  dependsOn: [raAcr, raKv, secAdminUrl, secApiDbPw, pgPeDns, pgExtensions]
}

output resourceGroup string = resourceGroup().name
output acrName string = acr.name
output acrLoginServer string = acr.properties.loginServer
output keyVaultName string = kv.name
output postgresServer string = pg.name
output postgresFqdn string = pg.properties.fullyQualifiedDomainName
output storageAccount string = storage.name
output filesContainer string = filesContainer
output environmentName string = cae.name
output environmentDefaultDomain string = cae.properties.defaultDomain
output customDomainVerificationId string = cae.properties.customDomainConfiguration.customDomainVerificationId
output apiApp string = names.api
output webApp string = names.web
output migrateJob string = names.migrate
output webUrl string = empty(customDomain) ? webDefaultOrigin : 'https://${customDomain}'
output webDefaultUrl string = webDefaultOrigin
