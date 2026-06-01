import express from 'express';
import pg from 'pg';
import crypto from 'crypto';

const { Pool } = pg;
const app = express();
const port = process.env.PORT || 8080;

app.use(express.json());

const requiredEnvVars = [
  'INSTANCE_CONNECTION_NAME',
  'DB_NAME',
  'DB_USER',
  'DB_PASSWORD',
  'SM8_API_KEY',
  'WEBHOOK_URL_TOKEN',
];

const JOB_BATCH_SIZE = 50;
const METADATA_BATCH_SIZE = 500;

const config = {};
let missingEnvVars = false;

console.log('--- Worker Startup ---');
requiredEnvVars.forEach((v) => {
  const raw = process.env[v];
  const value = typeof raw === 'string' ? raw.trim() : raw;

  if (value) {
    config[v] = value;
    console.log(`[OK] Loaded ${v}`);
  } else {
    console.error(`[ERROR] Missing required environment variable: ${v}`);
    missingEnvVars = true;
  }
});
console.log('--------------------');

let dbPool;
if (!missingEnvVars) {
  dbPool = new Pool({
    user: config.DB_USER,
    password: config.DB_PASSWORD,
    database: config.DB_NAME,
    host: `/cloudsql/${config.INSTANCE_CONNECTION_NAME}`,
    max: 5,
  });
}

async function checkDbConnection() {
  if (!dbPool) {
    console.error('DB connection check skipped: DB pool not initialized due to missing env vars.');
    return false;
  }

  const client = await dbPool.connect();
  try {
    const dbNameResult = await client.query('SELECT current_database();');
    console.log(`[OK] Database connection successful. Current database: "${dbNameResult.rows[0].current_database}"`);

    const tableCheckResult = await client.query(
      "SELECT EXISTS (SELECT FROM information_schema.tables WHERE table_schema = 'core' AND table_name = 'jobs');"
    );
    if (tableCheckResult.rows[0].exists) {
      console.log('[OK] Diagnostic check: `core.jobs` table found.');
    } else {
      console.warn('[WARN] Diagnostic check: `core.jobs` table NOT found.');
    }

    return true;
  } catch (error) {
    console.error('[ERROR] Database diagnostic check failed:', error.message);
    return false;
  } finally {
    client.release();
  }
}

function normalizeText(value) {
  return (value || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function createDeterministicUuid(name) {
  const normalized = normalizeText(name);
  const namespace = '1b671a64-40d5-491e-99b0-da01ff1f3341';

  const hash = crypto.createHash('sha1');
  hash.update(namespace, 'utf8');
  hash.update(normalized, 'utf8');
  const buffer = hash.digest();

  buffer[6] = (buffer[6] & 0x0f) | 0x50; // version 5
  buffer[8] = (buffer[8] & 0x3f) | 0x80; // RFC 4122 variant

  return [
    buffer.toString('hex', 0, 4),
    buffer.toString('hex', 4, 6),
    buffer.toString('hex', 6, 8),
    buffer.toString('hex', 8, 10),
    buffer.toString('hex', 10, 16),
  ].join('-');
}

function toTimestamp(dateStr) {
  if (!dateStr || String(dateStr).startsWith('0000-00-00')) {
    return null;
  }
  const d = new Date(dateStr);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function normalizePurchaseOrderNumber(po) {
  if (po == null) return null;

  const normalized = String(po)
    .trim()
    .replace(/^(?:purchase\s*order|po)\b[\s:#-]*/i, '')
    .replace(/\s*-\s*/g, '-')
    .replace(/\s+/g, ' ')
    .toUpperCase()
    .trim();

  return normalized || null;
}

function normalizePurchaseOrderBase(normalizedPo) {
  if (!normalizedPo) return null;

  if (/^\d+(?:-[A-Z0-9]+)+$/.test(normalizedPo)) {
    return normalizedPo.split('-')[0];
  }

  return normalizedPo;
}

function safeTitle(job) {
  if (job.generated_job_id && String(job.generated_job_id).trim()) {
    return String(job.generated_job_id).trim();
  }
  if (job.job_description && String(job.job_description).trim()) {
    return String(job.job_description).trim().slice(0, 100);
  }
  return String(job.uuid || '').trim();
}

function safeLocationName(job) {
  if (job.customfield_25th_hour_site && String(job.customfield_25th_hour_site).trim()) {
    return String(job.customfield_25th_hour_site).trim();
  }
  return String(job.job_address || '').trim();
}

async function fetchCompanyName(companyUuid) {
  if (!companyUuid) return null;

  const endpoint = `https://api.servicem8.com/api_1.0/company/${companyUuid}.json`;
  try {
    const response = await fetch(endpoint, {
      headers: {
        'X-Api-Key': config.SM8_API_KEY,
        'Accept': 'application/json',
      },
    });

    if (!response.ok) {
      console.warn(`[WARN] Failed to fetch company name for UUID ${companyUuid}. Status: ${response.status}`);
      return null;
    }

    const companyData = await response.json();
    return (companyData.name && String(companyData.name).trim()) || null;
  } catch (error) {
    console.error(`[ERROR] Exception while fetching company name for UUID ${companyUuid}:`, error.message);
    return null;
  }
}

function formatServiceM8Timestamp(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return [
    date.getUTCFullYear(),
    '-',
    pad(date.getUTCMonth() + 1),
    '-',
    pad(date.getUTCDate()),
    ' ',
    pad(date.getUTCHours()),
    ':',
    pad(date.getUTCMinutes()),
    ':',
    pad(date.getUTCSeconds()),
  ].join('');
}

async function fetchServiceM8Json(endpoint) {
  const response = await fetch(endpoint, {
    headers: {
      'X-Api-Key': config.SM8_API_KEY,
      'Accept': 'application/json',
    },
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`ServiceM8 API returned status ${response.status} for ${endpoint}: ${errorText}`);
  }

  return response.json();
}

async function fetchAllServiceM8Records(resourceName) {
  const allRecords = [];
  let skip = 0;

  while (true) {
    const endpoint = `https://api.servicem8.com/api_1.0/${resourceName}.json?$top=${METADATA_BATCH_SIZE}&$skip=${skip}`;
    const page = await fetchServiceM8Json(endpoint);

    if (!Array.isArray(page)) {
      throw new Error(`Unexpected ${resourceName}.json payload: expected array.`);
    }

    allRecords.push(...page);

    if (page.length < METADATA_BATCH_SIZE) {
      break;
    }

    skip += METADATA_BATCH_SIZE;
  }

  return allRecords;
}

async function getTableColumns(client, tableName) {
  const result = await client.query(
    `
      SELECT column_name
      FROM information_schema.columns
      WHERE table_schema = 'core'
        AND table_name = $1
    `,
    [tableName]
  );

  return new Set(result.rows.map((row) => row.column_name));
}

function hasOwnField(record, fieldName) {
  return Object.prototype.hasOwnProperty.call(record, fieldName);
}

function normalizeOptionalBoolean(value) {
  if (value == null) return null;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;

  const normalized = String(value).trim().toLowerCase();
  if (['true', 't', '1', 'yes', 'y'].includes(normalized)) return true;
  if (['false', 'f', '0', 'no', 'n'].includes(normalized)) return false;

  return null;
}

async function upsertMetadataLookup(client, tableName, idColumn, records) {
  if (!records.length) {
    console.log(`[INFO] No records returned for core.${tableName}.`);
    return 0;
  }

  const tableColumns = await getTableColumns(client, tableName);
  if (!tableColumns.has(idColumn) || !tableColumns.has('name')) {
    throw new Error(`core.${tableName} must include ${idColumn} and name columns.`);
  }

  const persistActive = tableColumns.has('active') && records.some((record) => hasOwnField(record, 'active'));
  const persistInactive = tableColumns.has('inactive') && records.some((record) => hasOwnField(record, 'inactive'));
  const columnNames = [
    idColumn,
    'name',
    ...(persistActive ? ['active'] : []),
    ...(persistInactive ? ['inactive'] : []),
  ];

  const values = [];
  const rowPlaceholders = [];
  let parameterIndex = 1;
  let insertedCount = 0;

  for (const record of records) {
    const metadataId = record?.uuid || record?.[idColumn] || null;
    const name = record?.name ? String(record.name).trim() : '';

    if (!metadataId || !name) {
      continue;
    }

    const rowValues = [metadataId, name];
    if (persistActive) {
      rowValues.push(normalizeOptionalBoolean(record.active));
    }
    if (persistInactive) {
      rowValues.push(normalizeOptionalBoolean(record.inactive));
    }

    values.push(...rowValues);
    rowPlaceholders.push(`(${rowValues.map(() => `$${parameterIndex++}`).join(', ')})`);
    insertedCount += 1;
  }

  if (!insertedCount) {
    console.log(`[INFO] No valid rows to upsert for core.${tableName}.`);
    return 0;
  }

  const updateAssignments = columnNames
    .filter((columnName) => columnName !== idColumn)
    .map((columnName) => `${columnName} = EXCLUDED.${columnName}`)
    .join(',\n              ');

  const query = `
    INSERT INTO core.${tableName} (${columnNames.join(', ')})
    VALUES ${rowPlaceholders.join(',\n           ')}
    ON CONFLICT (${idColumn}) DO UPDATE SET
              ${updateAssignments}
  `;

  await client.query(query, values);
  return insertedCount;
}

async function backfillJobMetadataReferences(client) {
  const categoryResult = await client.query(`
    UPDATE core.jobs AS job
       SET category_id = category_match.category_id
      FROM core.job_categories AS category_match
     WHERE job.category_id IS NULL
       AND job.raw ? 'category_uuid'
       AND NULLIF(job.raw->>'category_uuid', '') IS NOT NULL
       AND (job.raw->>'category_uuid') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       AND category_match.category_id = (job.raw->>'category_uuid')::uuid
  `);

  const queueResult = await client.query(`
    UPDATE core.jobs AS job
       SET queue_id = queue_match.queue_id
      FROM core.queues AS queue_match
     WHERE job.queue_id IS NULL
       AND job.raw ? 'queue_uuid'
       AND NULLIF(job.raw->>'queue_uuid', '') IS NOT NULL
       AND (job.raw->>'queue_uuid') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       AND queue_match.queue_id = (job.raw->>'queue_uuid')::uuid
  `);

  return {
    categoryBackfilled: categoryResult.rowCount || 0,
    queueBackfilled: queueResult.rowCount || 0,
  };
}

async function hydrateMetadataLookups() {
  console.log('--- Begin ServiceM8 Metadata Hydration ---');

  const [queues, categories] = await Promise.all([
    fetchAllServiceM8Records('queue'),
    fetchAllServiceM8Records('category'),
  ]);

  console.log(`[INFO] Fetched ${queues.length} queues from ServiceM8.`);
  console.log(`[INFO] Fetched ${categories.length} job categories from ServiceM8.`);

  const client = await dbPool.connect();
  try {
    await client.query('BEGIN');

    const queuesUpserted = await upsertMetadataLookup(client, 'queues', 'queue_id', queues);
    const categoriesUpserted = await upsertMetadataLookup(client, 'job_categories', 'category_id', categories);
    const backfillCounts = await backfillJobMetadataReferences(client);

    await client.query('COMMIT');

    console.log(`[INFO] Upserted ${queuesUpserted} queue rows into core.queues.`);
    console.log(`[INFO] Upserted ${categoriesUpserted} category rows into core.job_categories.`);
    console.log(
      `[INFO] Backfilled ${backfillCounts.queueBackfilled} core.jobs.queue_id values and ${backfillCounts.categoryBackfilled} core.jobs.category_id values.`
    );
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
    console.log('--- End ServiceM8 Metadata Hydration ---');
  }
}

async function processJobs(jobs) {
  let attempted = 0;
  let upserted = 0;
  const failedUuids = [];
  const companyNameCache = new Map();

  for (const job of jobs) {
    if (!job.uuid) continue;
    attempted += 1;

    const client = await dbPool.connect();
    try {
      await client.query('BEGIN');

      let companyNameValue = (job.company_name && String(job.company_name).trim()) || null;

      if (!companyNameValue && job.company_uuid) {
        if (companyNameCache.has(job.company_uuid)) {
          companyNameValue = companyNameCache.get(job.company_uuid);
        } else {
          const fetchedName = await fetchCompanyName(job.company_uuid);
          if (fetchedName) {
            companyNameValue = fetchedName;
            companyNameCache.set(job.company_uuid, fetchedName);
          }
        }
      }

      const clientName =
        companyNameValue ||
        (job.billing_address && String(job.billing_address).trim()) ||
        (job.job_address && String(job.job_address).trim()) ||
        (job.company_uuid && String(job.company_uuid).trim()) ||
        'Unknown Client';

      if (job.company_uuid) {
        await client.query(
          `
            INSERT INTO core.clients (
              client_id, name, company_name, email, phone, mobile,
              address, city, state, postcode, country,
              created_at, updated_at, raw
            )
            VALUES (
              $1, $2, $3, NULL, NULL, NULL,
              $4, NULL, NULL, NULL, NULL,
              NOW(), NOW(), $5::jsonb
            )
            ON CONFLICT (client_id) DO UPDATE SET
              name = EXCLUDED.name,
              company_name = EXCLUDED.company_name,
              address = EXCLUDED.address,
              updated_at = NOW(),
              raw = EXCLUDED.raw
          `,
          [
            job.company_uuid,
            clientName,
            companyNameValue,
            job.billing_address || null,
            JSON.stringify(job),
          ]
        );
      }

      const locationId = job.job_address ? createDeterministicUuid(job.job_address) : null;

      if (locationId) {
        await client.query(
          `
            INSERT INTO core.locations (
              location_id, name, address, latitude, longitude,
              created_at, updated_at, raw
            )
            VALUES (
              $1, $2, $3, $4, $5,
              NOW(), NOW(), $6::jsonb
            )
            ON CONFLICT (location_id) DO UPDATE SET
              name = EXCLUDED.name,
              address = EXCLUDED.address,
              latitude = EXCLUDED.latitude,
              longitude = EXCLUDED.longitude,
              updated_at = NOW(),
              raw = EXCLUDED.raw
          `,
          [
            locationId,
            safeLocationName(job),
            job.job_address || null,
            job.lat ?? null,
            job.lng ?? null,
            JSON.stringify(job),
          ]
        );
      }

      if (!job.status) {
        console.warn(`[WARN] Job UUID ${job.uuid} has no status. status_id will be null.`);
      }
      if (!job.category_uuid) {
        console.log(`[INFO] Job UUID ${job.uuid} has no category_uuid. category_id will be null.`);
      }
      if (!job.queue_uuid) {
        console.log(`[INFO] Job UUID ${job.uuid} has no queue_uuid. queue_id will be null.`);
      }
      if (!job.queue_assigned_staff_uuid) {
        console.log(`[INFO] Job UUID ${job.uuid} has no queue_assigned_staff_uuid. staff_assigned will be null.`);
      }

      const normalizedPurchaseOrderNumber = normalizePurchaseOrderNumber(job.purchase_order_number);
      const purchaseOrderBase = normalizePurchaseOrderBase(normalizedPurchaseOrderNumber);

      await client.query(
        `
          INSERT INTO core.jobs (
            job_id,
            title,
            description,
            status_id,
            category_id,
            queue_id,
            client_id,
            location_id,
            staff_assigned,
            purchase_order_number,
            purchase_order_number_normalized,
            purchase_order_base,
            created_at,
            updated_at,
            started_at,
            completed_at,
            latitude,
            longitude,
            raw
          )
          VALUES (
            $1,
            $2,
            $3,
            (SELECT status_id FROM core.job_status WHERE name = $4 LIMIT 1),
            (SELECT category_id FROM core.job_categories WHERE category_id = NULLIF($5, '')::uuid LIMIT 1),
            (SELECT queue_id FROM core.queues WHERE queue_id = NULLIF($6, '')::uuid LIMIT 1),
            $7,
            $8,
            (SELECT staff_id FROM core.staff WHERE staff_id = NULLIF($9, '')::uuid LIMIT 1),
            $10,
            $11,
            $12,
            $13,
            $14,
            $15,
            $16,
            $17,
            $18,
            $19::jsonb
          )
          ON CONFLICT (job_id) DO UPDATE SET
            title = EXCLUDED.title,
            description = EXCLUDED.description,
            status_id = EXCLUDED.status_id,
            category_id = EXCLUDED.category_id,
            queue_id = EXCLUDED.queue_id,
            client_id = EXCLUDED.client_id,
            location_id = EXCLUDED.location_id,
            staff_assigned = EXCLUDED.staff_assigned,
            purchase_order_number = EXCLUDED.purchase_order_number,
            purchase_order_number_normalized = EXCLUDED.purchase_order_number_normalized,
            purchase_order_base = EXCLUDED.purchase_order_base,
            created_at = EXCLUDED.created_at,
            updated_at = EXCLUDED.updated_at,
            started_at = EXCLUDED.started_at,
            completed_at = EXCLUDED.completed_at,
            latitude = EXCLUDED.latitude,
            longitude = EXCLUDED.longitude,
            raw = EXCLUDED.raw
        `,
        [
          job.uuid,
          safeTitle(job),
          job.job_description || null,
          job.status || null,
          job.category_uuid || null,
          job.queue_uuid || null,
          job.company_uuid || null,
          locationId,
          job.queue_assigned_staff_uuid || null,
          job.purchase_order_number || null,
          normalizedPurchaseOrderNumber,
          purchaseOrderBase,
          toTimestamp(job.date || job.work_order_date),
          toTimestamp(job.edit_date),
          toTimestamp(job.work_order_date),
          toTimestamp(job.completion_date),
          job.lat ?? null,
          job.lng ?? null,
          JSON.stringify(job),
        ]
      );

      await client.query('COMMIT');
      upserted += 1;
    } catch (error) {
      await client.query('ROLLBACK');
      console.error(`[ERROR] Failed to process job UUID ${job.uuid}:`, error.message);
      failedUuids.push(job.uuid);
    } finally {
      client.release();
    }
  }

  console.log(`[INFO] Jobs attempted: ${attempted}`);
  console.log(`[INFO] Jobs upserted: ${upserted}`);
  if (failedUuids.length > 0) {
    console.warn(`[WARN] Failed job UUIDs: [${failedUuids.join(', ')}]`);
  }
}

async function getSyncWatermark() {
  if (!dbPool) return null;

  const client = await dbPool.connect();
  try {
    // TODO: replace this with a dedicated sync state table
    const result = await client.query(
      `SELECT MAX(updated_at) AS last_sync
       FROM core.jobs
       WHERE updated_at IS NOT NULL`
    );

    if (result.rows.length && result.rows[0].last_sync) {
      const lastSync = new Date(result.rows[0].last_sync);
      console.log(`[INFO] Found sync watermark: ${lastSync.toISOString()}`);
      return lastSync;
    }

    console.log('[INFO] No sync watermark found, will perform a broad initial sync.');
    return null;
  } catch (error) {
    console.error('[ERROR] Failed to read sync watermark:', error.message);
    return null;
  } finally {
    client.release();
  }
}

async function setSyncWatermark(newWatermark) {
  // TODO: replace with dedicated persisted sync state table
  console.log(`[INFO] Sync watermark update skipped (TODO): ${newWatermark.toISOString()}`);
}

async function pollServiceM8() {
  console.log('--- Begin ServiceM8 Poll ---');

  try {
    try {
      await hydrateMetadataLookups();
    } catch (error) {
      console.error('[ERROR] Failed to hydrate queue/category metadata:', error.message);
    }

    const lastSyncTimestamp = await getSyncWatermark();
    let filter = '';

    if (lastSyncTimestamp) {
      const formattedDate = formatServiceM8Timestamp(lastSyncTimestamp);
      filter = `$filter=edit_date gt '${formattedDate}'`;
    }

    const endpoint = `https://api.servicem8.com/api_1.0/job.json?$top=${JOB_BATCH_SIZE}&$orderby=edit_date asc${filter ? '&' + filter : ''}`;
    console.log(`[INFO] Polling ServiceM8 with endpoint: ${endpoint}`);

    const data = await fetchServiceM8Json(endpoint);
    console.log(`[INFO] Fetched ${data.length} jobs from ServiceM8.`);

    if (data.length > 0) {
      const sampleIds = data.slice(0, 3).map((job) => job.uuid || job.generated_job_id || 'unknown').join(', ');
      console.log(`[INFO] Sample Job UUIDs/IDs: [${sampleIds}]`);

      await processJobs(data);

      const lastJob = data[data.length - 1];
      if (lastJob.edit_date) {
        const newWatermark = toTimestamp(lastJob.edit_date);
        if (newWatermark) {
          await setSyncWatermark(new Date(newWatermark));
        }
      }
    }
  } catch (error) {
    console.error('[ERROR] Failed to poll or process from ServiceM8:', error.message);
  }

  console.log('--- End ServiceM8 Poll ---');
}

async function handleSchedulerPoll(res) {
  console.log('Handling scheduler poll request...');
  const dbOk = await checkDbConnection();

  if (dbOk) {
    await pollServiceM8();
  } else {
    console.error('Aborting poll due to database connection failure.');
  }

  res.status(200).send('Scheduler poll diagnostics executed.');
}

app.post('/', async (req, res) => {
  const { body } = req;
  console.log('Received POST on / with body:', JSON.stringify(body));

  if (body && body.source === 'scheduler' && body.action === 'poll') {
    await handleSchedulerPoll(res);
  } else {
    console.warn('Received invalid or non-scheduler payload.');
    res.status(400).send('Bad Request: Invalid payload.');
  }
});

app.post('/webhooks/servicem8/:token', (req, res) => {
  const { token } = req.params;
  console.log(`Webhook received for token: ${token}`);

  let isAuthorized = false;
  try {
    const tokenBuffer = Buffer.from(token, 'utf8');
    const expectedTokenBuffer = Buffer.from(config.WEBHOOK_URL_TOKEN, 'utf8');

    if (tokenBuffer.length === expectedTokenBuffer.length) {
      isAuthorized = crypto.timingSafeEqual(tokenBuffer, expectedTokenBuffer);
    }
  } catch (error) {
    console.error('Error during token comparison:', error.message);
    isAuthorized = false;
  }

  if (!isAuthorized) {
    console.error('Invalid webhook token received.');
    return res.status(403).send('Forbidden: Invalid token.');
  }

  console.log('Webhook payload:', req.body);
  res.status(200).send('Webhook acknowledged.');
});

if (missingEnvVars) {
  console.error('\n[FATAL] Worker cannot start due to missing environment variables. Exiting.');
  process.exit(1);
} else {
  app.listen(port, () => {
    console.log(`[INFO] Worker service listening on port ${port}`);
    checkDbConnection();
  });
}
