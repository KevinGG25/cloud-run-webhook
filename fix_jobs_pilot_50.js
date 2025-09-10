import {google} from 'googleapis';
import fetch from 'node-fetch';

const SHEET_ID = '1NqfO6LWEFqMz9UxzdhKAAACFyu7fkujkCGRzBak4PA0';
const USER_PROJECT = 'th-ai-agent-467421';
const SM8_API_KEY = process.env.SM8_API_KEY;
const BASE = 'https://api.servicem8.com/api_1.0';

if(!SM8_API_KEY){ console.error('Missing SM8_API_KEY'); process.exit(1); }

const auth = await google.auth.getClient({
  scopes: ['https://www.googleapis.com/auth/spreadsheets','https://www.googleapis.com/auth/drive.readonly']
});
google.options({auth, headers:{'x-goog-user-project': USER_PROJECT}});
const sheets = google.sheets('v4');

async function sleep(ms){ return new Promise(r=>setTimeout(r,ms)); }

async function fetchJSON(url) {
  for (let a=1; a<=6; a++) {
    const r = await fetch(url, { headers: { 'X-Api-Key': SM8_API_KEY, 'Accept':'application/json' }});
    if (r.status === 429) { await sleep(1200 * a); continue; }
    if (!r.ok) throw new Error(`${url} ${r.status}`);
    return r.json();
  }
  throw new Error(`Retries exhausted: ${url}`);
}

async function resolveCompanyAndSite(companyOrSiteUuid) {
  if (!companyOrSiteUuid) return { company_uuid:null, company_name:'', site_uuid:null, site_name:'' };
  const c = await fetchJSON(`${BASE}/company/${companyOrSiteUuid}.json`);
  const head = (c?.head_office_uuid || '').trim();
  if (head) {
    const h = await fetchJSON(`${BASE}/company/${head}.json`);
    return {
      company_uuid: h?.uuid || head,
      company_name: h?.name || '',
      site_uuid: c?.uuid || companyOrSiteUuid,
      site_name: c?.name || ''
    };
  }
  return {
    company_uuid: c?.uuid || companyOrSiteUuid,
    company_name: c?.name || '',
    site_uuid: null,
    site_name: ''
  };
}

(async()=>{
  const read = await sheets.spreadsheets.values.get({
    spreadsheetId: SHEET_ID,
    range: 'Jobs!A2:K51'
  });
  const rows = read.data.values || [];
  console.log(`Loaded ${rows.length} rows (pilot)`);

  const updates = [];
  for (let i=0; i<rows.length; i++) {
    const rowNum = i + 2;
    const row = rows[i] || [];
    const uuid = (row[4] || '').trim();        // E
    const companyUuid = (row[10] || '').trim();// K
    if (!uuid || !companyUuid) continue;

    try {
      const r = await resolveCompanyAndSite(companyUuid);
      updates.push({ range: `Jobs!C${rowNum}:D${rowNum}`, values: [[ r.site_name||'', r.company_name||'' ]] });
      updates.push({ range: `Jobs!K${rowNum}:K${rowNum}`, values: [[ r.company_uuid||'' ]] });
      updates.push({ range: `Jobs!AJ${rowNum}:AJ${rowNum}`, values: [[ r.site_uuid||'' ]] });
    } catch(e) {
      console.warn(`Row ${rowNum} uuid=${uuid} resolve failed: ${e.message}`);
    }
    await sleep(150);
  }

  if (updates.length) {
    await sheets.spreadsheets.values.update({
      spreadsheetId: SHEET_ID,
      range: 'Jobs!AJ1:AJ1',
      valueInputOption: 'RAW',
      requestBody: { values: [['site_uuid']] }
    });

    await sheets.spreadsheets.values.batchUpdate({
      spreadsheetId: SHEET_ID,
      requestBody: { data: updates, valueInputOption: 'RAW' }
    });
    console.log(`Pilot wrote ${updates.length} ranges.`);
  } else {
    console.log('No updates prepared.');
  }
})();
