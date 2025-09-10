import {google} from 'googleapis';
import fetch from 'node-fetch';

const SHEET_ID='1NqfO6LWEFqMz9UxzdhKAAACFyu7fkujkCGRzBak4PA0';
const TAB_NAME='Jobs';
const MIN_COLUMNS_FOR_AJ = 36; // AJ = 36th column
const USER_PROJECT='th-ai-agent-467421';
const SM8_API_KEY=process.env.SM8_API_KEY || 'smk-4a8d4e-9a9f5d2eaa6ff97e-e7dbb3470854c95a';
const SM8_BASE='https://api.servicem8.com/api_1.0';

const auth=await google.auth.getClient({scopes:[
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/drive.readonly'
]});
google.options({auth,headers:{'x-goog-user-project':USER_PROJECT}});
const sheets=google.sheets('v4');

async function getSheetMeta(){
  const meta = await sheets.spreadsheets.get({spreadsheetId:SHEET_ID});
  const sheet = meta.data.sheets.find(s => s.properties.title === TAB_NAME);
  if(!sheet) throw new Error(`Tab "${TAB_NAME}" not found`);
  return {
    sheetId: sheet.properties.sheetId,
    columnCount: sheet.properties.gridProperties.columnCount
  };
}

async function ensureColumns(sheetId, have, need){
  if(have >= need) return false;
  await sheets.spreadsheets.batchUpdate({
    spreadsheetId: SHEET_ID,
    requestBody: {
      requests: [{
        updateSheetProperties: {
          properties: { sheetId, gridProperties: { columnCount: need } },
          fields: 'gridProperties.columnCount'
        }
      }]
    }
  });
  return true;
}

async function fetchJson(url){
  const res = await fetch(url, { headers: {'X-Api-Key':SM8_API_KEY,'Accept':'application/json'} });
  if(!res.ok) throw new Error(`${url} ${res.status}`);
  return res.json();
}

async function resolveCompanyAndSite(companyOrSiteUuid){
  if(!companyOrSiteUuid) return {company_uuid:null,company_name:'',site_uuid:null,site_name:''};
  const c = await fetchJson(`${SM8_BASE}/company/${companyOrSiteUuid}.json`);
  const head = (c?.head_office_uuid||'').trim();
  if(head){
    const h = await fetchJson(`${SM8_BASE}/company/${head}.json`);
    return {
      company_uuid: h?.uuid || head,
      company_name: h?.name || '',
      site_uuid: c?.uuid || companyOrSiteUuid,
      site_name: c?.name || ''
    };
  }
  // it's already head office
  return {
    company_uuid: c?.uuid || companyOrSiteUuid,
    company_name: c?.name || '',
    site_uuid: null,
    site_name: ''
  };
}

function chunk(arr,n){const out=[];for(let i=0;i<arr.length;i+=n) out.push(arr.slice(i,i+n));return out;}

(async()=>{
  const meta = await getSheetMeta();
  const grew = await ensureColumns(meta.sheetId, meta.columnCount, MIN_COLUMNS_FOR_AJ);
  if(grew) console.log(`Expanded columns to ${MIN_COLUMNS_FOR_AJ} to add AJ (site_uuid)`);

  // Read A:AJ so we can compare existing values
  const read=await sheets.spreadsheets.values.get({
    spreadsheetId: SHEET_ID,
    range: `${TAB_NAME}!A2:AJ`
  });
  const rows = read.data.values || [];
  console.log(`Loaded ${rows.length} job rows`);

  let toWrite = [];
  let updatedRows = 0;

  for(let i=0;i<rows.length;i++){
    const rowNum = i+2;
    const row   = rows[i] || [];

    const uuid          = (row[4]  || '').trim(); // E
    let   company_uuid0 = (row[10] || '').trim(); // K
    const curSiteName   = row[2]  || '';          // C
    const curCoName     = row[3]  || '';          // D
    const curCoUuid     = row[10] || '';          // K
    const curSiteUuid   = row[35] || '';          // AJ (36th col, 0-based index 35)

    if(!uuid) continue;

    // If company_uuid is missing, fetch job by UUID to obtain it
    if(!company_uuid0){
      try {
        // Prefer direct endpoint by UUID; fallback to query param if needed
        let job = null;
        try {
          job = await fetchJson(`${SM8_BASE}/job/${encodeURIComponent(uuid)}.json`);
        } catch {
          const arr = await fetchJson(`${SM8_BASE}/job.json?uuid=${encodeURIComponent(uuid)}&page_size=1`);
          job = Array.isArray(arr) && arr.length ? arr[0] : null;
        }
        if(job?.company_uuid) company_uuid0 = String(job.company_uuid).trim();
      } catch(e){
        console.warn(`Row ${rowNum} uuid=${uuid} job fetch failed: ${e.message}`);
      }
    }

    let resolved = {company_uuid:null,company_name:'',site_uuid:null,site_name:''};
    try {
      resolved = await resolveCompanyAndSite(company_uuid0);
    } catch(e){
      console.warn(`Row ${rowNum} uuid=${uuid} resolve failed: ${e.message}`);
      continue; // skip this row if we cannot resolve
    }

    const wantSiteName = resolved.site_name || '';
    const wantCoName   = resolved.company_name || '';
    const wantCoUuid   = resolved.company_uuid || '';
    const wantSiteUuid = resolved.site_uuid || '';

    // Only write if something differs
    const needC  = (curSiteName !== wantSiteName);
    const needD  = (curCoName   !== wantCoName);
    const needK  = (curCoUuid   !== wantCoUuid);
    const needAJ = (curSiteUuid !== wantSiteUuid);

    if(needC || needD){
      toWrite.push({ range:`${TAB_NAME}!C${rowNum}:D${rowNum}`, values:[[wantSiteName, wantCoName]] });
    }
    if(needK){
      toWrite.push({ range:`${TAB_NAME}!K${rowNum}:K${rowNum}`, values:[[wantCoUuid]] });
    }
    if(needAJ){
      toWrite.push({ range:`${TAB_NAME}!AJ${rowNum}:AJ${rowNum}`, values:[[wantSiteUuid]] });
    }

    if(needC || needD || needK || needAJ) updatedRows++;
    // Gentle pacing to avoid hammering ServiceM8
    if((i+1) % 50 === 0) await new Promise(r=>setTimeout(r, 200));
  }

  console.log(`Rows needing updates: ${updatedRows}`);
  if(toWrite.length === 0){
    console.log('No differences detected; nothing to write.');
    return;
  }

  // Batch writes in safe chunks (200 ranges per call)
  const chunks = chunk(toWrite, 200);
  for(let c=0;c<chunks.length;c++){
    const part = chunks[c];
    await sheets.spreadsheets.values.batchUpdate({
      spreadsheetId:SHEET_ID,
      requestBody:{ data: part, valueInputOption:'RAW' }
    });
    console.log(`Wrote chunk ${c+1}/${chunks.length} (${part.length} ranges)`);
    await new Promise(r=>setTimeout(r, 1100)); // ~1.1s throttle between calls
  }

  console.log('Sheet correction complete.');
})();
