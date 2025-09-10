import fs from 'fs';
import path from 'path';
import fetch from 'node-fetch';
import { google } from 'googleapis';

const SHEET_ID = '1NqfO6LWEFqMz9UxzdhKAAACFyu7fkujkCGRzBak4PA0'; // Jobs sheet
const TAB = 'Jobs';
const COL_SITE_NAME = 3;   // C
const COL_COMPANY_NAME = 4; // D
const COL_CUSTOMER_UUID = 11; // K
const COL_SITE_UUID = 36;  // AJ (A=1 ... AJ=36)

const SM8_API_KEY = process.env.SM8_API_KEY;
if (!SM8_API_KEY) { console.error('Missing SM8_API_KEY'); process.exit(1); }
const BASE = 'https://api.servicem8.com/api_1.0';
const headers = { 'X-Api-Key': SM8_API_KEY, 'Accept': 'application/json' };

const CACHE_NDJSON = path.join(process.cwd(), 'companies_cache.ndjson');

const sleep = (ms)=>new Promise(r=>setTimeout(r,ms));

async function authSheets() {
  const auth = await google.auth.getClient({
    scopes: ['https://www.googleapis.com/auth/spreadsheets']
  });
  return google.sheets({ version: 'v4', auth });
}

function loadLocalCache() {
  const map = new Map();
  if (fs.existsSync(CACHE_NDJSON)) {
    const rl = fs.readFileSync(CACHE_NDJSON,'utf8').split('\n');
    for (const line of rl) {
      if (!line.trim()) continue;
      try {
        const o = JSON.parse(line);
        if (o.uuid) map.set(o.uuid, { name: o.name || '', head_office_uuid: o.head_office_uuid ?? null });
      } catch {}
    }
    console.log(`Loaded local cache: ${map.size} records`);
  } else {
    console.log('No local NDJSON cache found (companies_cache.ndjson)');
  }
  return map;
}

async function fetchCompany(uuid) {
  const url = `${BASE}/company/${uuid}.json`;
  for (let attempt=1; attempt<=6; attempt++) {
    const res = await fetch(url, { headers });
    if (res.status === 429) { // rate limit
      const backoff = Math.min(15000, attempt * 2500);
      console.warn(`429 for ${uuid}. Backing off ${backoff}ms…`);
      await sleep(backoff);
      continue;
    }
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`${url} ${res.status}`);
    return res.json();
  }
  throw new Error(`Failed after retries for ${uuid}`);
}

async function resolveCompanies(uuids, cache) {
  const out = new Map();
  // First from local cache
  for (const u of uuids) {
    if (cache.has(u)) out.set(u, cache.get(u));
  }
  // Remaining from API (throttled)
  const missing = [...uuids].filter(u=>!out.has(u));
  console.log(`Need to fetch from API: ${missing.length}`);
  let done = 0;
  for (const u of missing) {
    try {
      const r = await fetchCompany(u);
      if (r && r.uuid) {
        out.set(r.uuid, { name: r.name || '', head_office_uuid: r.head_office_uuid ?? null });
      }
    } catch (e) {
      console.warn(`Fetch failed for ${u}: ${e.message}`);
    }
    done++;
    if (done % 25 === 0) {
      console.log(`Resolved ${done}/${missing.length}…`);
    }
    await sleep(250); // be nice
  }
  return out;
}

function chunk(arr, n) {
  const out = [];
  for (let i=0; i<arr.length; i+=n) out.push(arr.slice(i,i+n));
  return out;
}

async function main() {
  const sheets = await authSheets();

  // Read all rows (A:AJ)
  const { data } = await sheets.spreadsheets.values.get({
    spreadsheetId: SHEET_ID,
    range: `${TAB}!A:AJ`
  });
  const rows = data.values || [];
  if (rows.length < 2) { console.log('No data'); return; }

  // Ensure header exists for site_uuid
  const headersRow = rows[0] || [];
  if ((headersRow[COL_SITE_UUID-1] || '').trim() !== 'site_uuid') {
    headersRow[COL_SITE_UUID-1] = 'site_uuid';
    await sheets.spreadsheets.values.update({
      spreadsheetId: SHEET_ID,
      range: `${TAB}!AJ1:AJ1`,
      valueInputOption: 'RAW',
      requestBody: { values: [[ 'site_uuid' ]] }
    });
    console.log('Added header AJ1 = site_uuid');
  }

  // Collect customer UUIDs we need to resolve
  const uuids = new Set();
  for (let r=1; r<rows.length; r++) {
    const row = rows[r];
    const cust = (row[COL_CUSTOMER_UUID-1] || '').trim();
    if (cust) uuids.add(cust);
  }
  console.log(`Unique customer UUIDs: ${uuids.size}`);

  const local = loadLocalCache();
  const info = await resolveCompanies(uuids, local);

  // Prepare updates
  const updates = [];
  for (let r=1; r<rows.length; r++) {
    const row = rows[r] || [];
    const a1Row = r+1;

    const cust = (row[COL_CUSTOMER_UUID-1] || '').trim();
    if (!cust) continue;

    const comp = info.get(cust);
    if (!comp) continue; // unknown; skip

    const currentlySiteUuid = (row[COL_SITE_UUID-1] || '').trim();
    const currentSiteName = row[COL_SITE_NAME-1] || '';
    const currentCompanyName = row[COL_COMPANY_NAME-1] || '';

    let newSiteUuid = currentlySiteUuid;
    let newSiteName = currentSiteName;
    let newCompanyName = currentCompanyName;

    // If this cust uuid has a head_office_uuid -> it's a SITE
    if (comp.head_office_uuid) {
      newSiteUuid = cust;
      newSiteName = comp.name || '';
      // Look up head office to get company name
      const head = info.get(comp.head_office_uuid) || local.get(comp.head_office_uuid);
      if (head && head.name) {
        newCompanyName = head.name;
      } else {
        // If head office not in memory yet, leave as-is
        // (optional: could lazily fetch here)
      }
    } else {
      // It's a HEAD OFFICE (company)
      newSiteUuid = '';               // no specific site
      newSiteName = '';               // no site name
      newCompanyName = comp.name || '';
    }

    const want = [
      { range: `${TAB}!AJ${a1Row}:AJ${a1Row}`, values: [[ newSiteUuid ]] },
      { range: `${TAB}!C${a1Row}:D${a1Row}`,  values: [[ newSiteName, newCompanyName ]] }
    ];

    // Only write when something changes
    if (newSiteUuid !== currentlySiteUuid || newSiteName !== currentSiteName || newCompanyName !== currentCompanyName) {
      updates.push(...want);
    }
  }

  console.log(`Prepared ${updates.length} cell-range writes`);

  // Batch write with retries
  const groups = chunk(updates, 100);
  for (let i=0; i<groups.length; i++) {
    const part = groups[i];
    for (let attempt=1; attempt<=4; attempt++) {
      try {
        await sheets.spreadsheets.values.batchUpdate({
          spreadsheetId: SHEET_ID,
          requestBody: { data: part, valueInputOption: 'RAW' }
        });
        console.log(`Wrote chunk ${i+1}/${groups.length} (${part.length} ranges)`);
        break;
      } catch (e) {
        const code = e?.code || e?.response?.status;
        console.warn(`Chunk ${i+1} failed (attempt ${attempt}) code=${code}`);
        await sleep(1500 * attempt);
        if (attempt === 4) throw e;
      }
    }
    await sleep(1100);
  }

  console.log('Jobs sheet company/site normalization complete ✅');
}

main().catch(err=>{
  console.error(err?.response?.data ?? err);
  process.exit(1);
});
