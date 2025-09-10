import {google} from 'googleapis';

const USER_PROJECT = 'th-ai-agent-467421';

// === Target file/tabs ===
const EMAILS_RAW_ID = '1mwwmU1_OpfllNx783p6B915Znmnbt47t8uUB56QIzxs';
const TARGET_TAB = 'Domains';

// === Sources ===
// Master Companies (name -> UUID; we’ll use head offices)
const COMPANIES_SHEET_ID = '1QpVPnzNb2yej3LuSIv3-Pvz2ww85aQ9CwA6tRwiCH9s';

// Optional workbook with domain/name -> Company_ID
const EXTRA_MAP_SHEET_ID = '12XGvLIxt8g6fGoZbi6ULHKrkSAeQhImkn-8ZAjHN6mQ';

// Helper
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
const colLetter = (n)=> String.fromCharCode('A'.charCodeAt(0) + n);

// Read an entire tab, return rows and detected indices
async function readTab(sheets, spreadsheetId, tabName, wanted) {
  const res = await sheets.spreadsheets.values.get({
    spreadsheetId, range: `${tabName}!1:99999`
  }).catch(()=>null);
  if (!res || !res.data || !res.data.values || res.data.values.length === 0) return null;
  const rows = res.data.values;
  const hdr = rows[0] || [];
  const idx = findCols(hdr, wanted);
  return {rows, hdr, idx};
}

// Try a list of candidate tab names and header sets to build domain/name -> id
async function buildDomainAndNameMaps(sheets, spreadsheetId, candidates) {
  const domainToId = new Map();
  const nameToId = new Map();

  for (const c of candidates) {
    const got = await readTab(sheets, spreadsheetId, c.tab, c.headers);
    if (!got) continue;
    const {rows, idx} = got;

    for (let i=1;i<rows.length;i++){
      const r = rows[i] || [];
      const id = (idx.companyId !== -1 ? (r[idx.companyId] ?? '').toString().trim() : '');
      const nm = (idx.company !== -1 ? norm(r[idx.company] ?? '') : '');
      const dm = (idx.domain  !== -1 ? norm(r[idx.domain ] ?? '') : '');

      // If this source has Company_IDs, record them
      if (id) {
        if (dm) domainToId.set(dm, id);
        if (nm) nameToId.set(nm, id);
      } else {
        // Otherwise just build domain -> name, to resolve via Companies sheet later
        if (dm && nm && !nameToId.has(nm)) {
          // Store a placeholder name mapping (to be resolved later)
          nameToId.set(nm, '');
        }
      }
    }
  }
  return {domainToId, nameToId};
}

async function main(){
  // auth
  const auth = await google.auth.getClient({
    scopes: ['https://www.googleapis.com/auth/spreadsheets']
  });
  google.options({auth, headers:{'x-goog-user-project': USER_PROJECT}});
  const sheets = google.sheets('v4');

  // 1) Build domain/name -> Company_ID from the extra mapping workbook (if present)
  const extraCandidates = [
    { tab: 'Domains',   headers: {domain:['domain','email_domain'], company:['company','name'], companyId:['company_id','company_uuid','uuid']} },
    { tab: 'Companies', headers: {domain:['domain','email_domain'], company:['company','name'], companyId:['company_id','company_uuid','uuid']} },
    { tab: 'Directory', headers: {domain:['domain','email_domain'], company:['company','name'], companyId:['company_id','company_uuid','uuid']} },
    { tab: 'Sheet1',    headers: {domain:['domain','email_domain'], company:['company','name'], companyId:['company_id','company_uuid','uuid']} },
  ];
  let extraDomainToId = new Map();
  let extraNameToId   = new Map();
  if (EXTRA_MAP_SHEET_ID) {
    const m = await buildDomainAndNameMaps(sheets, EXTRA_MAP_SHEET_ID, extraCandidates);
    extraDomainToId = m.domainToId;
    extraNameToId   = m.nameToId;
  }
  console.log(`Extra map: ${extraDomainToId.size} domain→ID, ${[...extraNameToId.values()].filter(v=>v).length} name→ID`);

  // 2) Build domain/name from tabs in Emails_Raw (domain -> company names; may not have IDs)
  const emailsRawCandidates = [
    { tab: 'Domains',                 headers: {domain:['domain'], company:['company','company_name'], companyId:['company_id','uuid','company_uuid','head_office_uuid']} },
    { tab: 'SubVendorDomains',        headers: {domain:['domain'], company:['company','vendor','name'], companyId:['company_id','uuid','company_uuid']} },
    { tab: 'Emails_Raw',              headers: {domain:['domain'], company:['company','name'], companyId:['company_id','uuid']} },
    { tab: 'Important Email Addresses', headers: {domain:['domain'], company:['company','name'], companyId:['company_id','uuid']} },
  ];
  const m2 = await buildDomainAndNameMaps(sheets, EMAILS_RAW_ID, emailsRawCandidates);
  const rawDomainToId = m2.domainToId; // likely empty (no IDs) but ok
  const rawNameToId   = m2.nameToId;

  // Merge domain->ID (prefer extra workbook, then Emails_Raw if it had ids)
  const domainToId = new Map([...rawDomainToId, ...extraDomainToId]); // latter overwrites former if exists
  const nameToId   = new Map([...rawNameToId,   ...extraNameToId]);

  // 3) Build name -> head-office UUID from Master Companies sheet
  //    We only take rows that look like head-office (head_office_uuid is blank or equals uuid)
  const comp = await sheets.spreadsheets.values.get({
    spreadsheetId: COMPANIES_SHEET_ID, range: 'A1:Z999999'
  });
  const crows = comp.data.values || [];
  const ch = crows[0] || [];
  const cidx = findCols(ch, {
    name: ['name','company','company_name'],
    uuid: ['uuid','company_uuid'],
    head: ['head_office_uuid','head office uuid','headofficeuuid']
  });
  const nameToUuid = new Map();
  for (let i=1;i<crows.length;i++){
    const r = crows[i] || [];
    const nm = norm(r[cidx.name] ?? '');
    const id = (r[cidx.uuid] ?? '').toString().trim();
    const ho = (cidx.head === -1 ? '' : (r[cidx.head] ?? '').toString().trim());
    if (!nm || !id) continue;
    const isHead = !ho || ho === id;
    if (isHead && !nameToUuid.has(nm)) nameToUuid.set(nm, id);
  }
  console.log(`Companies master: ${nameToUuid.size} head-office names mapped to UUID`);

  // 4) Read target Domains tab and compute updates for missing Company_ID
  const trg = await sheets.spreadsheets.values.get({
    spreadsheetId: EMAILS_RAW_ID, range: `${TARGET_TAB}!1:99999`
  });
  const rows = trg.data.values || [];
  if (rows.length === 0) { console.log('Domains tab empty.'); return; }
  const th = rows[0] || [];
  const tidx = findCols(th, {
    domain: ['domain','email_domain','domain_name'],
    company: ['company','company_name','name'],
    companyId: ['company_id','company_uuid','head_office_uuid','uuid']
  });
  if (tidx.domain === -1 || tidx.companyId === -1) {
    console.error(`Domains tab missing "Domain" or "Company_ID". Headers:`, th);
    process.exit(1);
  }

  const updates = [];
  let filled = 0;

  for (let i=1;i<rows.length;i++){
    const r = rows[i] || [];
    const curId = (r[tidx.companyId] ?? '').toString().trim();
    if (curId) continue;

    const d = norm(r[tidx.domain]);
    const n = tidx.company !== -1 ? norm(r[tidx.company]) : '';

    // 1) direct domain -> ID (from extra workbook preferred)
    let newId = '';
    if (d && domainToId.has(d)) newId = domainToId.get(d);

    // 2) try domain -> name (from Emails_Raw) then name -> ID (from extra) or name -> UUID (from companies)
    if (!newId) {
      // find a name for this domain
      let guessName = '';
      // reverse search in Emails_Raw-derived names: no reverse index, so try name fields if present
      guessName = n;
      if (!guessName) {
        // Nothing to do; leave blank
      }
      if (guessName) {
        // Prefer external name->ID if available; else master name->UUID
        if (nameToId.has(guessName) && nameToId.get(guessName)) {
          newId = nameToId.get(guessName);
        } else if (nameToUuid.has(guessName)) {
          newId = nameToUuid.get(guessName);
        }
      }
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

  // 5) Batch write in chunks
  const chunk = (arr,n)=>{const out=[];for(let i=0;i<arr.length;i+=n) out.push(arr.slice(i,i+n));return out;};
  const chunks = chunk(updates, 200);
  for (let c=0;c<chunks.length;c++){
    const part = chunks[c];
    await sheets.spreadsheets.values.batchUpdate({
      spreadsheetId: EMAILS_RAW_ID,
      requestBody: { data: part, valueInputOption: 'RAW' }
    });
    console.log(`Wrote chunk ${c+1}/${chunks.length} (${part.length} cells)`);
    await sleep(1100);
  }
  console.log('Domains.Company_ID backfill complete ✅');
}

main().catch(err=>{ console.error(err?.response?.data ?? err); process.exit(1); });
