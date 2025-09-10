import {google} from 'googleapis';

const PROJECT_ID = process.env.GOOGLE_CLOUD_PROJECT || 'th-ai-agent-467421';
const SHEET_ID   = process.env.SHEET_ID || '1NqfO6LWEFqMz9UxzdhKAAACFyu7fkujkCGRzBak4PA0';
const SM8_API_KEY= process.env.SM8_API_KEY || 'smk-4a8d4e-9a9f5d2eaa6ff97e-e7dbb3470854c95a';

function ok(label){ console.log(`OK ${label}`); }
function fail(label,msg){ console.error(`FAIL ${label}: ${msg}`); process.exit(1); }

try {
  const auth = await google.auth.getClient({
    scopes: [
      'https://www.googleapis.com/auth/cloud-platform',
      'https://www.googleapis.com/auth/spreadsheets.readonly'
    ]
  });
  google.options({ auth, headers: { 'x-goog-user-project': PROJECT_ID } });
  const sheets = google.sheets('v4');

  try {
    const meta = await sheets.spreadsheets.get({ spreadsheetId: SHEET_ID, includeGridData: false });
    if (!meta?.data?.properties?.title) fail('SHEETS_METADATA', 'no title returned');
    ok(`SHEETS_METADATA title="${meta.data.properties.title}"`);
  } catch(e) {
    fail('SHEETS_METADATA', e?.response?.data?.error?.message || e.message);
  }

  try {
    const r = await sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: 'Jobs!A1:E5' });
    const rows = r?.data?.values?.length || 0;
    ok(`SHEETS_READ rows=${rows}`);
  } catch(e) {
    fail('SHEETS_READ', e?.response?.data?.error?.message || e.message);
  }

  try {
    const res = await fetch('https://api.servicem8.com/api_1.0/job.json?page=1&page_size=1', {
      headers: { 'X-Api-Key': SM8_API_KEY, 'Accept':'application/json' }
    });
    if (!res.ok) fail('SERVICEM8_HTTP', `status ${res.status}`);
    const js = await res.json();
    if (!Array.isArray(js)) fail('SERVICEM8_PARSE', 'unexpected response');
    ok(`SERVICEM8_KEY jobs_returned=${js.length}`);
  } catch(e) {
    fail('SERVICEM8_FETCH', e.message);
  }

  ok('SUMMARY all checks passed');
  process.exit(0);
} catch(e) {
  fail('INIT', e.message);
}
