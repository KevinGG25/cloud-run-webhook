import {google} from 'googleapis';
const SHEET_ID='1NqfO6LWEFqMz9UxzdhKAAACFyu7fkujkCGRzBak4PA0';
const auth=await google.auth.getClient({scopes:['https://www.googleapis.com/auth/spreadsheets.readonly']});
google.options({auth,headers:{'x-goog-user-project':'th-ai-agent-467421'}});
const sheets=google.sheets('v4');
const r=await sheets.spreadsheets.values.get({spreadsheetId:SHEET_ID,range:'Jobs!E2:E'});
const rows=(r.data.values||[]).map(v=>String(v?.[0]||'').trim()).filter(Boolean).length;
console.log(JSON.stringify({sheet_uuid_rows:rows}));
