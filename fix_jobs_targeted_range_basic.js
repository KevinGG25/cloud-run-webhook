import {google} from 'googleapis';
import fetch from 'node-fetch';

// ---- CONFIG ----
const SHEET_ID='1NqfO6LWEFqMz9UxzdhKAAACFyu7fkujkCGRzBak4PA0';
const USER_PROJECT='th-ai-agent-467421';
const START=2, END=21; // adjust as needed
const SM8_API_KEY = process.env.SM8_API_KEY; // MUST be set: smk-...

if (!SM8_API_KEY) { console.error('Missing SM8_API_KEY'); process.exit(1); }

const BASE='https://api.servicem8.com/api_1.0';
const sleep = (ms)=>new Promise(r=>setTimeout(r,ms));

const auth = await google.auth.getClient({
  scopes: ['https://www.googleapis.com/auth/spreadsheets',
           'https://www.googleapis.com/auth/drive.readonly']
});
google.options({auth, headers:{'x-goog-user-project': USER_PROJECT}});
const sheets = google.sheets('v4');

function basicAuthHeader() {
  // username = API key, password = 'x'
  const token = Buffer.from(`${SM8_API_KEY}:x`).toString('base64');
  return { 'Authorization': `Basic ${token}`, 'Accept':'application/json' };
}

async function fetchJSON(url){
  for (let a=1; a<=6; a++){
    const r = await fetch(url, { headers: basicAuthHeader() });
    if (r.status === 429) { await sleep(800*a); continue; }
    if (!r.ok) {
      const t = await r.text().catch(()=> '');
      throw new Error(`${url} ${r.status} ${t.slice(0,200)}`);
    }
    return r.json();
  }
  throw new Error(`Retries exhausted: ${url}`);
}

// Normalize “company_or_site_uuid” into {company, site}
async function resolveCompanyAndSite(companyOrSiteUuid){
  if(!companyOrSiteUuid) return {company_uuid:null, company_name:'', site_uuid:null, site_name:''};
  const c = await fetchJSON(`${BASE}/company/${companyOrSiteUuid}.json`);
  const head = (c?.head_office_uuid || '').trim();

  // If it has a head office, then c == site; head == company
  if (head) {
    const h = await fetchJSON(`${BASE}/company/${head}.json`);
    return {
      company_uuid: h?.uuid || head,
      company_name: h?.name || '',
      site_uuid: c?.uuid || companyOrSiteUuid,
      site_name: c?.name || ''
    };
  }
  // Otherwise c is the company itself (no site)
  return {
    company_uuid: c?.uuid || companyOrSiteUuid,
    company_name: c?.name || '',
    site_uuid: null,
    site_name: ''
  };
}

async function ensureSiteUuidHeader(){
  const r = await sheets.spreadsheets.values.get({spreadsheetId:SHEET_ID, range:'Jobs!AJ1:AJ1'});
  const v = r.data.values?.[0]?.[0] || '';
  if(v !== 'site_uuid'){
    await sheets.spreadsheets.values.update({
      spreadsheetId:SHEET_ID,
      range:'Jobs!AJ1:AJ1',
      valueInputOption:'RAW',
      requestBody:{ values: [['site_uuid']] }
    });
    console.log('Added AJ1 header = site_uuid');
  }
}

(async()=>{
  await ensureSiteUuidHeader();

  // Read target range
  const get = await sheets.spreadsheets.values.get({
    spreadsheetId:SHEET_ID, range:`Jobs!A${START}:AJ${END}`
  });
  const rows = get.data.values || [];

  const updates = [];
  for (let i=0; i<rows.length; i++){
    const rowNum = START + i;
    const r = rows[i] || [];
    const uuid = (r[4]||'').trim();        // E
    const companyUuid = (r[10]||'').trim(); // K

    if (!uuid) continue;
    if (!companyUuid) {
      console.warn(`Row ${rowNum} uuid=${uuid}: no company_uuid in K — skipping`);
      continue;
    }

    try {
      const x = await resolveCompanyAndSite(companyUuid);
      // C,D,K,AJ writes
      updates.push({ range:`Jobs!C${rowNum}:D${rowNum}`,  values:[[ x.site_name||'', x.company_name||'' ]] });
      updates.push({ range:`Jobs!K${rowNum}:K${rowNum}`,  values:[[ x.company_uuid||'' ]] });
      updates.push({ range:`Jobs!AJ${rowNum}:AJ${rowNum}`,values:[[ x.site_uuid||'' ]] });
      console.log(`Row ${rowNum} ok -> site="${x.site_name}" company="${x.company_name}"`);
    } catch (e) {
      console.warn(`Row ${rowNum} uuid=${uuid} failed: ${e.message}`);
    }

    // Gentle throttle (helps ServiceM8 + Sheets)
    await sleep(120);
  }

  // Write in small chunks
  for (let i=0; i<updates.length; i+=60){
    const slice = updates.slice(i, i+60);
    await sheets.spreadsheets.values.batchUpdate({
      spreadsheetId:SHEET_ID,
      requestBody:{ data: slice, valueInputOption:'RAW' }
    });
    console.log(`Wrote ${i+slice.length}/${updates.length}`);
    await sleep(1200);
  }

  console.log('Targeted fix complete ✅');
})();
