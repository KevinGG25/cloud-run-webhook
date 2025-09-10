import { google } from 'googleapis';
import { Firestore } from '@google-cloud/firestore';

const PROJECT_ID = process.env.GOOGLE_CLOUD_PROJECT || 'th-ai-agent-467421';
const SHEET_ID   = '1NqfO6LWEFqMz9UxzdhKAAACFyu7fkujkCGRzBak4PA0';

async function testSheets() {
  const auth = await google.auth.getClient({
    scopes: [
      'https://www.googleapis.com/auth/spreadsheets.readonly',
      'https://www.googleapis.com/auth/drive.readonly'
    ]
  });
  google.options({ auth, headers: { 'x-goog-user-project': PROJECT_ID } });
  const sheets = google.sheets('v4');
  const r = await sheets.spreadsheets.values.get({
    spreadsheetId: SHEET_ID,
    range: 'Jobs!A1:E1'
  });
  const values = r.data.values || [];
  if (!values.length) throw new Error('Sheets read returned no data');
  console.log('SHEETS_OK header:', JSON.stringify(values[0]));
}

async function testFirestore() {
  const db = new Firestore({ projectId: PROJECT_ID });
  const docRef = db.collection('diagnostics').doc();
  const payload = { created_at: new Date().toISOString(), note: 'Connectivity check' };
  await docRef.set(payload);
  console.log('FIRESTORE_WRITE_OK doc:', docRef.id);
  await docRef.delete();
  console.log('FIRESTORE_DELETE_OK doc:', docRef.id);
}

(async () => {
  try {
    await testSheets();
    await testFirestore();
    console.log('ALL_GOOD ✅');
  } catch (e) {
    console.error('DIAG_FAILED ❌');
    console.error(e && e.response ? e.response.data || e.response : e);
    process.exit(1);
  }
})();
