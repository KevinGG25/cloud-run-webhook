import {google} from 'googleapis';
import fetch from 'node-fetch';

const PROJECT_ID='th-ai-agent-467421';
const SHEET_ID='1NqfO6LWEFqMz9UxzdhKAAACFyu7fkujkCGRzBak4PA0';
const SM8_API_KEY=process.env.SM8_API_KEY || 'smk-4a8d4e-9a9f5d2eaa6ff97e-e7dbb3470854c95a';
const API='https://api.servicem8.com/api_1.0';

// TUNE: how many rows per batch write
const UPDATE_BATCH_SIZE = 400;   // values.batchUpdate
const APPEND_BATCH_SIZE = 400;   // values.append multi-row
const WRITE_COOLDOWN_MS = 900;   // pause after each write request to avoid per-minute cap

const auth=await google.auth.getClient({scopes:['https://www.googleapis.com/auth/spreadsheets']});
google.options({auth,headers:{'x-goog-user-project':PROJECT_ID}});
const sheets=google.sheets('v4');

const meta=await sheets.spreadsheets.get({spreadsheetId:SHEET_ID});
const jobsSheet=meta.data.sheets.find(s=>s.properties?.title==='Jobs');
if(!jobsSheet){ console.error('Jobs sheet not found'); process.exit(1); }
const SHEET_TAB_ID=jobsSheet.properties.sheetId;

// Helpers
async function sleep(ms){ return new Promise(r=>setTimeout(r,ms)); }
async function sm8(path){
  for(let attempt=0;;attempt++){
    const r=await fetch(`${API}${path}`,{headers:{'X-Api-Key':SM8_API_KEY,'Accept':'application/json'}});
    if(r.status===429 || r.status>=500){
      const backoff=Math.min(1000*(attempt+1),10000);
      await sleep(backoff);
      continue;
    }
    if(!r.ok) throw new Error(`${path} -> ${r.status}`);
    return r.json();
  }
}
function buildRow(job={},company={},queue={},invoice={}){
  return [
    job.generated_job_id||'',
    job.purchase_order_number||'',
    (company.site_name||company.site||''),
    (company.name||''),
    String(job.uuid||'').trim(),
    job.job_description||'',
    job.job_address||'',
    job.geo_city||'',
    job.geo_state||'',
    job.geo_postcode||'',
    job.company_uuid||'',
    (queue.name||''),
    job.queue_uuid||'',
    Array.isArray(job.badges)?job.badges.join(';'):(job.badges||''),
    job.ready_to_invoice||'',
    job.ready_to_invoice_stamp||'',
    job.status||'',
    job.quote_date||'',
    job.work_order_date||'',
    job.completion_date||'',
    (invoice.total||invoice.total_price||''),
    job.edit_date||'',
    (job.created_date||job.job_created_date||''),
    (invoice.invoice_number||''),
    (invoice.subtotal_price||''),
    (invoice.total_tax_price||''),
    (invoice.total_price||''),
    (job.unsuccessful_date||''),
    (job.work_done_description||''),
    (job.next_booking_date_extended||''),
    (job.next_booking_date||''),
    (job.next_booking_time||''),
    (invoice.payment_method||''),
    (invoice.booked_by_name||''),
    (Array.isArray(job.badges_uuid)?job.badges_uuid.join(';'):(job.badges_uuid||''))
  ];
}

// Build in-memory index of existing UUID -> rows, and next append row
async function loadIndex(){
  const r=await sheets.spreadsheets.values.get({spreadsheetId:SHEET_ID,range:'Jobs!E2:E'});
  const vals=r.data.values||[];
  const map=new Map();
  for(let i=0;i<vals.length;i++){
    const row=i+2;
    const uuid=String(vals[i]?.[0]||'').trim().toLowerCase();
    if(!uuid) continue;
    if(!map.has(uuid)) map.set(uuid,[]);
    map.get(uuid).push(row);
  }
  // next row after data: header at 1, data starts at 2
  const nextRow = vals.length + 2;
  return {map, nextRow};
}

async function flushUpdates(data){
  if(data.length===0) return;
  // batchUpdate can carry many ranges in a single request (counts as 1 write)
  await sheets.spreadsheets.values.batchUpdate({
    spreadsheetId: SHEET_ID,
    requestBody: { valueInputOption:'USER_ENTERED', data }
  });
  await sleep(WRITE_COOLDOWN_MS);
}
async function flushAppends(valuesArray, nextRowRef){
  if(valuesArray.length===0) return;
  // Append all rows in one request (counts as 1 write)
  await sheets.spreadsheets.values.append({
    spreadsheetId: SHEET_ID,
    range: 'Jobs!A1',
    valueInputOption: 'USER_ENTERED',
    insertDataOption: 'INSERT_ROWS',
    requestBody: { values: valuesArray }
  });
  // Advance nextRow pointer
  nextRowRef.value += valuesArray.length;
  await sleep(WRITE_COOLDOWN_MS);
}

let page=1, touched=0, added=0, updated=0;
const {map:uuidIndex, nextRow:initialNext} = await loadIndex();
const nextRowRef = { value: initialNext };

let updateBuffer=[];  // items: { range: `Jobs!A${row}`, values:[rowVals] }
let appendBuffer=[];  // items: [rowVals]

async function flushIfNeeded(force=false){
  if(force || updateBuffer.length>=UPDATE_BATCH_SIZE){
    await flushUpdates(updateBuffer);
    updateBuffer.length=0;
  }
  if(force || appendBuffer.length>=APPEND_BATCH_SIZE){
    await flushAppends(appendBuffer, nextRowRef);
    appendBuffer.length=0;
  }
}

for(;;){
  const jobs=await sm8(`/job.json?page=${page}&page_size=200`);
  if(!Array.isArray(jobs)||jobs.length===0) break;

  for(const j of jobs){
    if(!j?.uuid) continue;
    const uuid=String(j.uuid).trim().toLowerCase();

    let company={}, queue={}, invoice={};
    try{ if(j.company_uuid) company=await sm8(`/company/${encodeURIComponent(j.company_uuid)}.json`);}catch{}
    try{ if(j.queue_uuid)   queue=await sm8(`/queue/${encodeURIComponent(j.queue_uuid)}.json`);}catch{}
    try{
      const inv=await sm8(`/invoice.json?job_uuid=${encodeURIComponent(j.uuid)}`);
      if(Array.isArray(inv)&&inv.length) invoice=inv[0];
    }catch{}

    const vals=buildRow(j,company,queue,invoice);
    const rows=uuidIndex.get(uuid)||[];

    if(rows.length>=1){
      // Update the first (lowest) row only
      const row=rows.slice().sort((a,b)=>a-b)[0];
      updateBuffer.push({range:`Jobs!A${row}`,majorDimension:'ROWS',values:[vals]});
      updated++; touched++;
    }else{
      // Queue for append; we'll account rows after append flush
      appendBuffer.push(vals);
      // Optimistically record its future row so duplicates in same pass update instead of append twice
      uuidIndex.set(uuid,[nextRowRef.value + appendBuffer.length - 1]);
      added++; touched++;
    }

    if(touched%200===0) console.log(JSON.stringify({touched,added,updated,page}));
    await flushIfNeeded(false);
  }

  page++;
}

// Final flush
await flushIfNeeded(true);

console.log(JSON.stringify({done:true,touched,added,updated}));
