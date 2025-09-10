import {google} from 'googleapis';
const SHEET_ID='1NqfO6LWEFqMz9UxzdhKAAACFyu7fkujkCGRzBak4PA0';

const auth = await google.auth.getClient({
  scopes: [
    'https://www.googleapis.com/auth/spreadsheets',
    'https://www.googleapis.com/auth/drive.readonly'
  ]
});
google.options({auth, headers:{'x-goog-user-project':'th-ai-agent-467421'}});
const sheets = google.sheets('v4');

await sheets.spreadsheets.values.update({
  spreadsheetId: SHEET_ID,
  range: 'Jobs!A1',
  valueInputOption: 'RAW',
  requestBody: { values: [['generated_job_id']] }
});
console.log('Write OK');
