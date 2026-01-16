import express from 'express';
import bodyParser from 'body-parser';
import fetch from 'node-fetch';
import { google } from 'googleapis';
import { Client } from 'pg';

/* =========================
   App Setup
   ========================= */

const app = express();
app.use(bodyParser.json());

const PORT = process.env.PORT || 8080;

/* =========================
   ServiceM8 API
   ========================= */

const API = 'https://api.servicem8.com/api_1.0';
const SM8_API_KEY = process.env.SM8_API_KEY;

async function sm8(path) {
  const res = await fetch(`${API}${path}`, {
    headers: {
      'X-Api-Key': SM8_API_KEY,
      'Accept': 'application/json',
    },
  });
  if (!res.ok) {
    throw new Error(`ServiceM8 ${path} → ${res.status}`);
  }
  return res.json();
}

/* =========================
   Google Sheets
   ========================= */

const SHEET_ID = process.env.SHEET_ID;

const auth = await google.auth.getClient({
  scopes: ['https://www.googleapis.com/auth/spreadsheets'],
});
google.options({ auth });
const sheets = google.sheets({ version: 'v4' });

async function appendRow(values) {
  const res = await sheets.spreadsheets.values.append({
    spreadsheetId: SHEET_ID,
    range: 'Jobs!A1',
    valueInputOption: 'USER_ENTERED',
    insertDataOption: 'INSERT_ROWS',
    requestBody: { values: [values] },
  });

  const updatedRange = res.data.updates?.updatedRange || '';
  const match = updatedRange.match(/!A(\d+)/);
  return match ? parseInt(match[1], 10) : -1;
}

/* =========================
   Cloud SQL (Postgres)
   ========================= */

const pgClient = new Client({
  host: process.env.DB_HOST,
  database: process.env.DB_NAME,
  user: process.env.DB_USER,
  password: process.env.DB_PASS,
  port: 5432,
});

await pgClient.connect();

/* =========================
   Canonical Job Mapper
   ========================= */

function mapJobToRow(job) {
  return {
    uuid: job.uuid ?? null,
    job_number: job.generated_job_id ?? null,
    status: job.status ?? null,
    job_description: job.job_description ?? null,
    work_done_description: job.work_done_description ?? null,
    job_address: job.job_address ?? null,
    company_uuid: job.company_uuid ?? null,
    company_name: job.company_name ?? null,
    purchase_order_number: job.purchase_order_number ?? null,
    category: job.category ?? null,

    opened_date: job.create_date ?? job.jobcreated_date ?? null,
    quote_date: job.quote_date ?? null,
    accepted_date: job.work_order_date ?? null,
    completed_date: job.completion_date ?? null,
    unsuccessful_date: job.unsuccessful_date ?? null,
    invoice_date: job.job_invoice_date ?? null,
    invoice_due_date: job.invoice_due_date ?? null,

    total_price: job.total_price ?? null,
    subtotal_price: job.subtotal_price ?? null,
    materials_subtotal_price: job.materials_subtotal_price ?? null,
    labour_subtotal_price: job.labour_subtotal_price ?? null,
    total_tax_price: job.total_tax_price ?? null,
    amount_paid: job.amount_paid ?? null,
    balance_due: job.balance_due ?? null,

    booked_by_name: job.booked_by_name ?? null,

    last_checkin_start: job.last_checkin_start ?? null,
    last_checkin_end: job.last_checkin_end ?? null,
    last_checkin_staff_name: job.last_checkin_staff_name ?? null,
    total_checkin_duration: job.total_checkin_duration ?? null,

    active: job.active == null ? null : Boolean(Number(job.active)),
    create_date: job.create_date ?? null,
    edit_date: job.edit_date ?? null,

    custom_fields: extractCustomFields(job),
  };
}

function extractCustomFields(job) {
  const known = new Set([
    'uuid','generated_job_id','status','job_description','work_done_description',
    'job_address','company_uuid','company_name','purchase_order_number','category',
    'create_date','jobcreated_date','quote_date','work_order_date','completion_date',
    'unsuccessful_date','job_invoice_date','invoice_due_date',
    'total_price','subtotal_price','materials_subtotal_price',
    'labour_subtotal_price','total_tax_price','amount_paid','balance_due',
    'booked_by_name','last_checkin_start','last_checkin_end',
    'last_checkin_staff_name','total_checkin_duration','active','edit_date'
  ]);

  const extras = {};
  for (const [k, v] of Object.entries(job)) {
    if (!known.has(k)) extras[k] = v;
  }
  return extras;
}

/* =========================
   Webhook Handler
   ========================= */

app.post('/', async (req, res) => {
  try {
    const msg = req.body?.message;
    if (!msg?.data) return res.status(204).end();

    const decoded = JSON.parse(
      Buffer.from(msg.data, 'base64').toString('utf8')
    );

    const uuid = String(decoded.uuid || '').trim();
    if (!uuid) return res.status(204).end();

    const job = await sm8(`/job/${encodeURIComponent(uuid)}.json`);

    /* ---- Cloud SQL UPSERT ---- */
    const row = mapJobToRow(job);

    await pgClient.query(
      `
      INSERT INTO core.jobs (
        uuid, job_number, status, job_description, work_done_description,
        job_address, company_uuid, company_name, purchase_order_number, category,
        opened_date, quote_date, accepted_date, completed_date, unsuccessful_date,
        invoice_date, invoice_due_date, total_price, subtotal_price,
        materials_subtotal_price, labour_subtotal_price, total_tax_price,
        amount_paid, balance_due, booked_by_name, last_checkin_start,
        last_checkin_end, last_checkin_staff_name, total_checkin_duration,
        active, create_date, edit_date, custom_fields
      ) VALUES (
        $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,
        $11,$12,$13,$14,$15,$16,$17,$18,$19,$20,
        $21,$22,$23,$24,$25,$26,$27,$28,$29,$30,
        $31,$32,$33,$34
      )
      ON CONFLICT (uuid) DO UPDATE SET
        job_number = EXCLUDED.job_number,
        status = EXCLUDED.status,
        job_description = EXCLUDED.job_description,
        work_done_description = EXCLUDED.work_done_description,
        job_address = EXCLUDED.job_address,
        company_uuid = EXCLUDED.company_uuid,
        company_name = EXCLUDED.company_name,
        purchase_order_number = EXCLUDED.purchase_order_number,
        category = EXCLUDED.category,
        opened_date = EXCLUDED.opened_date,
        quote_date = EXCLUDED.quote_date,
        accepted_date = EXCLUDED.accepted_date,
        completed_date = EXCLUDED.completed_date,
        unsuccessful_date = EXCLUDED.unsuccessful_date,
        invoice_date = EXCLUDED.invoice_date,
        invoice_due_date = EXCLUDED.invoice_due_date,
        total_price = EXCLUDED.total_price,
        subtotal_price = EXCLUDED.subtotal_price,
        materials_subtotal_price = EXCLUDED.materials_subtotal_price,
        labour_subtotal_price = EXCLUDED.labour_subtotal_price,
        total_tax_price = EXCLUDED.total_tax_price,
        amount_paid = EXCLUDED.amount_paid,
        balance_due = EXCLUDED.balance_due,
        booked_by_name = EXCLUDED.booked_by_name,
        last_checkin_start = EXCLUDED.last_checkin_start,
        last_checkin_end = EXCLUDED.last_checkin_end,
        last_checkin_staff_name = EXCLUDED.last_checkin_staff_name,
        total_checkin_duration = EXCLUDED.total_checkin_duration,
        active = EXCLUDED.active,
        create_date = EXCLUDED.create_date,
        edit_date = EXCLUDED.edit_date,
        custom_fields = EXCLUDED.custom_fields
      `,
      [
        row.uuid,
        row.job_number,
        row.status,
        row.job_description,
        row.work_done_description,
        row.job_address,
        row.company_uuid,
        row.company_name,
        row.purchase_order_number,
        row.category,
        row.opened_date,
        row.quote_date,
        row.accepted_date,
        row.completed_date,
        row.unsuccessful_date,
        row.invoice_date,
        row.invoice_due_date,
        row.total_price,
        row.subtotal_price,
        row.materials_subtotal_price,
        row.labour_subtotal_price,
        row.total_tax_price,
        row.amount_paid,
        row.balance_due,
        row.booked_by_name,
        row.last_checkin_start,
        row.last_checkin_end,
        row.last_checkin_staff_name,
        row.total_checkin_duration,
        row.active,
        row.create_date,
        row.edit_date,
        row.custom_fields
      ]
    );

    /* ---- Sheets mirror ---- */
    await appendRow([
      row.job_number,
      row.company_name,
      row.status,
      row.job_description,
    ]);

    return res.status(204).end();
  } catch (err) {
    console.error('worker error:', err);
    return res.status(204).end();
  }
});

/* =========================
   Start Server
   ========================= */

app.listen(PORT, () => {
  console.log('sm8-worker listening on', PORT);
});
