import {google} from 'googleapis';

// === CONFIG: put your sheet IDs here ===
const EMAILS_RAW_SHEET_ID = '1mwwmU1_OpfllNx783p6B915Znmnbt47t8uUB56QIzxs';
const IMPORTANT_SHEET_ID  = '12XGvLIxt8g6fGoZbi6ULHKrkSAeQhImkn-8ZAjHN6mQ';
const USER_PROJECT        = 'th-ai-agent-467421'; // quota/billing project

// Tabs we’ll use
const EMAILS_TAB   = 'Domains'; // Emails_Raw → Domains tab
const SOURCE_TABS  = ['Domains', 'Companies', 'Directory', 'Sheet1']; 
// We'll scan these tabs in the Important sheet and auto-detect columns

// Utility
const sleep = (ms) => new Promise(r=>setTimeout(r,ms));
const norm  = (s) => (String(s||'').trim().toLowerCase());

// Find column indices by header names (case-insensitive, supports variants)
function findCols(headerRow, wanted) {
  const map = {};
  headerRow.forEach((h, i) => { map[norm(h)] = i; });
  const idx = {};
  for (const [key, variants] of Object.entries(wanted)) {
    let found = -1;
    for (const v of variants) {
      const j = map[norm(v)];
      if (j != null && j !== -1) { found = j; break; }
    }
    idx[key] = found;
  }
  return idx;
}

async function main() {
  // Auth
  const auth = await google.auth.getClient({
    scopes: ['https://www.googleapis.com/auth/spreadsheets']
  });
  google.options({auth, headers:{'x-goog-user-project': USER_PROJECT}});
  const sheets = google.sheets('v4');

  // --- 1) Build mapping from IMPORTANT sheet ---
  // We’ll collect from the first tab that has usable headers.
  let domainToCompanyId = new Map();
  let nameToCompanyId   = new Map();
  let sourceUsed = null;

  for (const tab of SOURCE_TABS) {
    try {
      const r = await sheets.spreadsheets.values.get({
        spreadsheetId: IMPORTANT_SHEET_ID,
        range: `${tab}!1:99999`
      });
      const rows = r.data.values || [];
      if (rows.length === 0) continue;

      const headers = rows[0] || [];
      // Look for typical header names
      const idx = findCols(headers, {
        domain: ['domain','domains','email_domain','website','host'],
        companyId: ['company_id','company_uuid','head_office_uuid','companyid'],
        companyName: ['company','company_name','name','client','brand']
      });

      // We need at least one of (domain or companyName) and companyId
      if (idx.companyId === -1 || (idx.domain === -1 && idx.companyName === -1)) continue;

      // Build maps
      for (let i=1;i<rows.length;i++){
        const row = rows[i] || [];
        const companyId  = row[idx.companyId] ?? '';
        if (!companyId) continue;
        if (idx.domain !== -1) {
          const d = norm(row[idx.domain]);
          if (d) domainToCompanyId.set(d, companyId);
        }
        if (idx.companyName !== -1) {
          const n = norm(row[idx.companyName]);
          if (n) nameToCompanyId.set(n, companyId);
        }
      }
      sourceUsed = tab;
      console.log(`Loaded ${domainToCompanyId.size} domain → Company_ID and ${nameToCompanyId.size} name → Company_ID from Important sheet tab "${tab}".`);
      break; // stop at the first good tab
    } catch (e) {
      // Keep trying other tabs
    }
  }

  if (!sourceUsed) {
    console.error('Could not find a usable tab in Important Email Addresses & Domains. Checked:', SOURCE_TABS.join(', '));
    process.exit(1);
  }

  // --- 2) Read Emails_Raw → Domains tab ---
  const rr = await sheets.spreadsheets.values.get({
    spreadsheetId: EMAILS_RAW_SHEET_ID,
    range: `${EMAILS_TAB}!1:99999`
  });
  const rows = rr.data.values || [];
  if (rows.length === 0) {
    console.log('Emails_Raw Domains tab has no rows.');
    return;
  }

  const headers = rows[0] || [];
  const idx = findCols(headers, {
    domain: ['domain','email_domain','domain_name'],
    companyName: ['company','company_name','name'],
    companyId: ['company_id','company_uuid','head_office_uuid']
  });

  if (idx.domain === -1 || idx.companyId === -1) {
    console.error(`Domains tab is missing required columns. Found headers: ${JSON.stringify(headers)}`);
    console.error('Need at least "Domain" and "Company_ID" (or recognized variants).');
    process.exit(1);
  }

  // --- 3) Prepare updates for blank Company_ID cells ---
  const updates = [];
  let filled = 0;

  for (let i=1; i<rows.length; i++) {
    const row = rows[i] || [];
    const domainVal = norm(row[idx.domain]);
    const currentId = String(row[idx.companyId] ?? '').trim();
    if (currentId) continue; // already set

    let newId = '';
    // 1) Try exact domain match
    if (domainVal && domainToCompanyId.has(domainVal)) {
      newId = domainToCompanyId.get(domainVal);
    }

    // 2) If still empty and we have a company name in Emails_Raw, try matching by name
    if (!newId && idx.companyName !== -1) {
      const nameVal = norm(row[idx.companyName]);
      if (nameVal && nameToCompanyId.has(nameVal)) {
        newId = nameToCompanyId.get(nameVal);
      }
    }

    if (newId) {
      // Column letter for Company_ID
      const colLetter = String.fromCharCode('A'.charCodeAt(0) + idx.companyId);
      const rowNum = i+1; // 1-based
      updates.push({
        range: `${EMAILS_TAB}!${colLetter}${rowNum}:${colLetter}${rowNum}`,
        values: [[ newId ]]
      });
      filled++;
    }
  }

  console.log(`Rows to fill: ${filled}`);

  if (updates.length === 0) {
    console.log('Nothing to update. Done.');
    return;
  }

  // --- 4) Batch update (chunk & throttle) ---
  const chunk = (arr,n)=>{const out=[];for(let i=0;i<arr.length;i+=n) out.push(arr.slice(i,i+n));return out;};
  const chunks = chunk(updates, 200);
  for (let c=0; c<chunks.length; c++) {
    const part = chunks[c];
    await sheets.spreadsheets.values.batchUpdate({
      spreadsheetId: EMAILS_RAW_SHEET_ID,
      requestBody: { data: part, valueInputOption:'RAW' }
    });
    console.log(`Wrote chunk ${c+1}/${chunks.length} (${part.length} cells)`);
    await sleep(1100);
  }

  console.log('Company_ID backfill complete ✅');
}

main().catch(err=>{
  console.error(err);
  process.exit(1);
});
