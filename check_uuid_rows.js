import {google} from 'googleapis';

const SHEET_ID = '1NqfO6LWEFqMz9UxzdhKAAACFyu7fkujkCGRzBak4PA0';
const UUID = process.argv[2] || '';

if (!UUID) { console.error('Usage: node check_uuid_rows.js <uuid>'); process.exit(1); }

const norm = UUID.trim().toLowerCase();

const auth = await google.auth.getClient({ scopes: ['https://www.googleapis.com/auth/spreadsheets.readonly'] });
google.options({ auth });
const sheets = google.sheets('v4');

const resp = await sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: 'Jobs!E2:E' });
const values = resp.data.values || [];
const rows = [];
for (let i = 0; i < values.length; i++) {
  const cell = String(values[i]?.[0] ?? '').trim().toLowerCase();
  if (cell === norm) rows.push(i + 2);
}
console.log(JSON.stringify({ uuid: UUID, rows }, null, 2));
