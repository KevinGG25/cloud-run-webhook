import {google} from 'googleapis';
const auth = await google.auth.getClient({scopes:['https://www.googleapis.com/auth/spreadsheets.readonly']});
google.options({auth, headers:{'x-goog-user-project':'th-ai-agent-467421'}});
const sheets = google.sheets('v4');

async function ping(id, range, label){
  try{
    const r = await sheets.spreadsheets.values.get({spreadsheetId:id, range});
    const row = (r.data.values||[])[0]||[];
    console.log(`${label}: OK ->`, row);
  }catch(e){
    console.error(`${label}:`, e.response?.data || e.message);
  }
}

await ping('12XGvLIxt8g6fGoZbi6ULHKrkSAeQhImkn-8ZAjHN6mQ','Domains!A1:C1','Important Email Addresses & Domains');
await ping('1QpVPnzNb2yej3LuSIv3-Pvz2ww85aQ9CwA6tRwiCH9s','A1:D1','Master Companies');
