import express from 'express';
import bodyParser from 'body-parser';
import {google} from 'googleapis';
import fetch from 'node-fetch';

const app = express();
app.use(bodyParser.json());

const SHEET_ID = process.env.SHEET_ID;
const SM8_API_KEY = process.env.SM8_API_KEY;

const auth = await google.auth.getClient({ scopes: ['https://www.googleapis.com/auth/spreadsheets'] });
google.options({ auth });
const sheets = google.sheets('v4');

const API = 'https://api.servicem8.com/api_1.0';
async function sm8(path) {
  const res = await fetch(`${API}${path}`, {
    headers: { 'X-Api-Key': SM8_API_KEY, 'Accept': 'application/json' }
  });
  if (!res.ok) throw new Error(`ServiceM8 ${path} -> ${res.status}`);
  return res.json();
}

function buildRow(job = {}, company = {}, queue = {}, invoice = {}) {
  return [
    job.generated_job_id || '',
    job.purchase_order_number || '',
    (company.site_name || company.site || ''),
    (company.name || ''),
    String(job.uuid || '').trim(),
    job.job_description || '',
    job.job_address || '',
    job.geo_city || '',
    job.geo_state || '',
    job.geo_postcode || '',
    job.company_uuid || '',
    (queue.name || ''),
    job.queue_uuid || '',
    Array.isArray(job.badges) ? job.badges.join(';') : (job.badges || ''),
    job.ready_to_invoice || '',
    job.ready_to_invoice_stamp || '',
    job.status || '',
    job.quote_date || '',
    job.work_order_date || '',
    job.completion_date || '',
    (invoice.total || invoice.total_price || ''),
    job.edit_date || '',
    (job.created_date || job.job_created_date || ''),
    (invoice.invoice_number || ''),
    (invoice.subtotal_price || ''),
    (invoice.total_tax_price || ''),
    (invoice.total_price || ''),
    (job.unsuccessful_date || ''),
    (job.work_done_description || ''),
    (job.next_booking_date_extended || ''),
    (job.next_booking_date || ''),
    (job.next_booking_time || ''),
    (invoice.payment_method || ''),
    (invoice.booked_by_name || ''),
    (Array.isArray(job.badges_uuid) ? job.badges_uuid.join(';') : (job.badges_uuid || ''))
  ];
}

async function findAllRowsByUuid(uuid) {
  const norm = String(uuid).trim().toLowerCase();
  const resp = await sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: 'Jobs!E2:E' });
  const values = resp.data.values || [];
  const rows = [];
  for (let i = 0; i < values.length; i++) {
    const cell = String(values[i]?.[0] ?? '').trim().toLowerCase();
    if (cell === norm) rows.push(i + 2);
  }
  return rows;
}

async function updateRow(rowNumber, values) {
  await sheets.spreadsheets.values.update({
    spreadsheetId: SHEET_ID,
    range: `Jobs!A${rowNumber}`,
    valueInputOption: 'USER_ENTERED',
    requestBody: { values: [values] }
  });
}

async function appendRow(values) {
  const res = await sheets.spreadsheets.values.append({
    spreadsheetId: SHEET_ID,
    range: 'Jobs!A1',
    valueInputOption: 'USER_ENTERED',
    insertDataOption: 'INSERT_ROWS',
    requestBody: { values: [values] }
  });
  const updatedRange = res.data.updates?.updatedRange || '';
  const m = updatedRange.match(/!A(\d+)/);
  return m ? parseInt(m[1], 10) : -1;
}

async function dedupeKeepLowestRow(rows) {
  if (rows.length <= 1) return;
  rows.sort((a, b) => a - b);
  const keep = rows[0];
  const deletes = rows.slice(1).reverse();
  const requests = deletes.map(r => ({
    deleteDimension: { range: { sheetId: 0, dimension: 'ROWS', startIndex: r - 1, endIndex: r } }
  }));
  await sheets.spreadsheets.batchUpdate({ spreadsheetId: SHEET_ID, requestBody: { requests } });
  return keep;
}

app.post('/', async (req, res) => {
  try {
    const msg = req.body?.message;
    if (!msg?.data) return res.status(204).end();
    const decoded = JSON.parse(Buffer.from(msg.data, 'base64').toString('utf8'));
    const body = JSON.parse(decoded.body || '{}');
    const uuid = String(body.uuid || '').trim();
    if (!uuid) return res.status(204).end();

    const job = await sm8(`/job/${encodeURIComponent(uuid)}.json`);
    let company = {};
    if (job?.company_uuid) company = await sm8(`/company/${encodeURIComponent(job.company_uuid)}.json`);
    let queue = {};
    if (job?.queue_uuid) queue = await sm8(`/queue/${encodeURIComponent(job.queue_uuid)}.json`);
    let invoice = {};
    if (job?.uuid) {
      const invoices = await sm8(`/invoice.json?job_uuid=${encodeURIComponent(job.uuid)}`);
      invoice = Array.isArray(invoices) && invoices.length ? invoices[0] : {};
    }

    const values = buildRow(job, company, queue, invoice);
    const existing = await findAllRowsByUuid(job.uuid);
    if (existing.length >= 1) {
      await updateRow(existing[0], values);
      if (existing.length > 1) await dedupeKeepLowestRow(existing);
      return res.status(204).end();
    }
    const appendedRow = await appendRow(values);
    const nowAll = await findAllRowsByUuid(job.uuid);
    if (nowAll.length > 1) {
      const kept = await dedupeKeepLowestRow(nowAll);
      if (kept !== appendedRow) await updateRow(kept, values);
    }
    return res.status(204).end();
  } catch (e) {
    console.error('worker error:', e);
    return res.status(204).end();
  }
});

const port = process.env.PORT || 8080;
app.listen(port, () => console.log('sm8-worker upsert listening on :', port));
