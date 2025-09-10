import {google} from 'googleapis';

const SHEET_ID = '1mwwmU1_OpfllNx783p6B915Znmnbt47t8uUB56QIzxs'; // Emails_Raw
const USER_PROJECT = 'th-ai-agent-467421';

// tabs
const SOURCE_TAB = 'Important Email Addresses';
const TARGET_TAB = 'Domains';

const sleep = (ms)=>new Promise(r=>setTimeout(r,ms));
const norm = s => String(s ?? '').trim().toLowerCase();

function findCols(headerRow, wanted) {
  const map = {};
  (headerRow||[]).forEach((h,i)=>map[norm(h)]=i);
  const out = {};
  for (const [key, variants] of Object.entries(wanted)) {
    let idx = -1;
    for (const v of variants) {
      const j = map[norm(v)];
      if (j !== undefined) { idx = j; break; }
    }
    out[key] = idx;
  }
  return out;
}

async function main(){
  // auth
  const auth = await google.auth.getClient({
    scopes: ['https://www.googleapis.com/auth/spreadsheets']
  });
  google.options({auth, headers:{'x-goog-user-project': USER_PROJECT}});
  const sheets = google.sheets('v4');

  // --- Build map from SOURCE_TAB ---
  const src = await sheets.spreadsheets.values.get({
    spreadsheetId: SHEET_ID,
    range: `${SOURCE_TAB}!1:99999`
  }).catch(e=>{
    console.error(`Could not read tab "${SOURCE_TAB}" in Emails_Raw.`, e?.response?.data ?? e.message);
    process.exit(1);
  });

  const srows = src.data.values || [];
  if (srows.length === 0) {
    console.error(`Source tab "${SOURCE_TAB}" is empty.`);
    process.exit(1);
  }
  const sh = srows[0] || [];
  const sidx = findCols(sh, {
    domain: ['domain','email_domain','host','website'],
    company: ['company','company_name','name','client','brand'],
    companyId: ['company_id','company_uuid','head_office_uuid','uuid']
  });
  if (sidx.companyId === -1 || (sidx.domain === -1 && sidx.company === -1)) {
    console.error(`Source tab "${SOURCE_TAB}" is missing needed headers. Found:`, sh);
    process.exit(1);
  }

  const domainToId = new Map();
  const nameToId   = new Map();

  for (let i=1;i<srows.length;i++){
    const r = srows[i] || [];
    const id = (r[sidx.companyId] ?? '').toString().trim();
    if (!id) continue;
    if (sidx.domain !== -1) {
      const d = norm(r[sidx.domain]);
      if (d) domainToId.set(d, id);
    }
    if (sidx.company !== -1) {
      const n = norm(r[sidx.company]);
      if (n) nameToId.set(n, id);
    }
  }
  console.log(`Loaded ${domainToId.size} domain→ID and ${nameToId.size} name→ID from "${SOURCE_TAB}".`);

  // --- Read TARGET_TAB (Domains) ---
  const trg = await sheets.spreadsheets.values.get({
    spreadsheetId: SHEET_ID,
    range: `${TARGET_TAB}!1:99999`
  });
  const rows = trg.data.values || [];
  if (rows.length === 0) {
    console.log('Domains tab is empty.');
    return;
  }
  const th = rows[0] || [];
  const tidx = findCols(th, {
    domain: ['domain','email_domain','domain_name'],
    company: ['company','company_name','name'],
    companyId: ['company_id','company_uuid','head_office_uuid']
  });
  if (tidx.domain === -1 || tidx.companyId === -1) {
    console.error(`Domains tab missing "Domain" or "Company_ID". Headers:`, th);
    process.exit(1);
  }

  // Prepare updates for blanks
  const updates = [];
  let filled = 0;
  const colLetter = (n)=> String.fromCharCode('A'.charCodeAt(0) + n);

  for (let i=1;i<rows.length;i++){
    const r = rows[i] || [];
    const curId = (r[tidx.companyId] ?? '').toString().trim();
    if (curId) continue;

    const d = norm(r[tidx.domain]);
    let newId = '';
    if (d && domainToId.has(d)) newId = domainToId.get(d);

    if (!newId && tidx.company !== -1) {
      const n = norm(r[tidx.company]);
      if (n && nameToId.has(n)) newId = nameToId.get(n);
    }
    if (!newId) continue;

    const cellCol = colLetter(tidx.companyId);
    const cellRow = i+1;
    updates.push({
      range: `${TARGET_TAB}!${cellCol}${cellRow}:${cellCol}${cellRow}`,
      values: [[newId]]
    });
    filled++;
  }

  console.log(`Rows to fill: ${filled}`);
  if (!updates.length) { console.log('Nothing to update.'); return; }

  // chunked write
  const chunk = (arr,n)=>{const out=[];for(let i=0;i<arr.length;i+=n) out.push(arr.slice(i,i+n));return out;};
  const chunks = chunk(updates, 200);
  for (let c=0;c<chunks.length;c++){
    const part = chunks[c];
    await sheets.spreadsheets.values.batchUpdate({
      spreadsheetId: SHEET_ID,
      requestBody: { data: part, valueInputOption: 'RAW' }
    });
    console.log(`Wrote chunk ${c+1}/${chunks.length} (${part.length} cells)`);
    await sleep(1100);
  }
  console.log('Domains.Company_ID backfill complete ✅');
}

main().catch(err=>{ console.error(err); process.exit(1); });
