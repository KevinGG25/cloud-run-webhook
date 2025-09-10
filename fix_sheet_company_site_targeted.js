import {google} from 'googleapis';
import fetch from 'node-fetch';

const SHEET_ID='1NqfO6LWEFqMz9UxzdhKAAACFyu7fkujkCGRzBak4PA0';
const USER_PROJECT='th-ai-agent-467421';
const SM8_API_KEY=process.env.SM8_API_KEY || 'smk-4a8d4e-9a9f5d2eaa6ff97e-e7dbb3470854c95a';
const SM8_BASE='https://api.servicem8.com/api_1.0';

function sleep(ms){ return new Promise(r=>setTimeout(r,ms)); }

async function fetchJsonWithBackoff(url, headers, maxAttempts=8){
  for(let attempt=1; attempt<=maxAttempts; attempt++){
    const res = await fetch(url,{headers});
    if(res.status===429){
      const backoff = Math.min(20000, attempt*1500);
      console.warn(`429 on ${url} — sleeping ${backoff}ms`);
      await sleep(backoff);
      continue;
    }
    if(!res.ok){
      const txt = await res.text().catch(()=> '');
      throw new Error(`${url} ${res.status} ${txt.slice(0,200)}`);
    }
    return res.json();
  }
  throw new Error(`Failed after ${maxAttempts} attempts: ${url}`);
}

async function resolveCompanyAndSite(companyOrSiteUuid){
  if(!companyOrSiteUuid) return {company_uuid:null,company_name:'',site_uuid:null,site_name:''};
  const headers={'X-Api-Key':SM8_API_KEY,'Accept':'application/json'};
  const c = await fetchJsonWithBackoff(`${SM8_BASE}/company/${companyOrSiteUuid}.json`, headers);
  const head = c?.head_office_uuid || '';
  if(head && head.trim()){
    const h = await fetchJsonWithBackoff(`${SM8_BASE}/company/${head}.json`, headers);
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

function chunk(arr,n){const out=[];for(let i=0;i<arr.length;i+=n) out.push(arr.slice(i,i+n));return out;}

(async()=>{
  // Auth with quota project header
  const auth=await google.auth.getClient({scopes:[
    'https://www.googleapis.com/auth/spreadsheets',
    'https://www.googleapis.com/auth/drive.readonly'
  ]});
  google.options({auth,headers:{'x-goog-user-project':USER_PROJECT}});
  const sheets=google.sheets('v4');

  // Ensure AJ1 header exists
  const hdr = await sheets.spreadsheets.values.get({spreadsheetId:SHEET_ID,range:'Jobs!A1:AI1'});
  const headerRow = hdr.data.values?.[0] || [];
  if (headerRow[35] !== 'site_uuid') { // AJ is index 35 (A=0 … AJ=35)
    await sheets.spreadsheets.values.update({
      spreadsheetId:SHEET_ID,
      range:'Jobs!AJ1',
      valueInputOption:'RAW',
      requestBody:{values:[['site_uuid']]}
    });
    console.log('Added header AJ1 = site_uuid');
  }

  // Read uuids & company_uuid columns
  const read=await sheets.spreadsheets.values.get({
    spreadsheetId:SHEET_ID, range:'Jobs!A2:AJ'
  });
  const rows=read.data.values||[];
  console.log(`Loaded ${rows.length} rows`);

  // Collect distinct company_uuids we need to resolve (K col index 10)
  const want = new Map(); // company_uuid -> array of rowNums needing it
  rows.forEach((row,i)=>{
    const rowNum = i+2;
    const company_uuid0 = (row[10]||'').trim();
    if(company_uuid0){
      if(!want.has(company_uuid0)) want.set(company_uuid0, []);
      want.get(company_uuid0).push(rowNum);
    }
  });
  console.log(`Unique company/site UUIDs to resolve: ${want.size}`);

  // Resolve each company_uuid once, with throttling/backoff
  const cache = new Map();
  let resolvedCount=0, failedCount=0;
  for (const [uuid, list] of want.entries()){
    try{
      const r = await resolveCompanyAndSite(uuid);
      cache.set(uuid, r);
      resolvedCount++;
      if (resolvedCount % 200 === 0) console.log(`Resolved ${resolvedCount}/${want.size}…`);
      await sleep(300); // gentle throttle
    } catch(e){
      console.warn(`Resolve failed for ${uuid}: ${e.message}`);
      failedCount++;
      cache.set(uuid, {company_uuid:null,company_name:'',site_uuid:null,site_name:''});
      await sleep(1000);
    }
  }
  console.log(`Resolution complete: ok=${resolvedCount}, failed=${failedCount}`);

  // Prepare updates for all rows using the cached resolution
  const updates=[];
  rows.forEach((row,i)=>{
    const rowNum = i+2;
    const company_uuid0 = (row[10]||'').trim();
    if (!company_uuid0) return;
    const r = cache.get(company_uuid0);
    if (!r) return;

    // C(site_name), D(company_name), K(normalized head office uuid), AJ(site_uuid)
    updates.push({ range:`Jobs!C${rowNum}:D${rowNum}`, values:[[ r.site_name||'', r.company_name||'' ]]});
    updates.push({ range:`Jobs!K${rowNum}:K${rowNum}`, values:[[ r.company_uuid||'' ]]});
    updates.push({ range:`Jobs!AJ${rowNum}:AJ${rowNum}`, values:[[ r.site_uuid||'' ]]});
  });
  console.log(`Prepared ${updates.length} range updates`);

  // Batch write in chunks to respect quota
  const chunks = chunk(updates, 200);
  for(let c=0;c<chunks.length;c++){
    const part = chunks[c];
    await sheets.spreadsheets.values.batchUpdate({
      spreadsheetId:SHEET_ID,
      requestBody:{ data: part, valueInputOption:'RAW' }
    });
    console.log(`Wrote chunk ${c+1}/${chunks.length} (${part.length} ranges)`);
    await sleep(1200); // ~1.2s between writes
  }

  console.log('Sheet correction complete.');
})();
