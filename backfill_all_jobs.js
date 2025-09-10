import {google} from 'googleapis';
import fetch from 'node-fetch';

const PROJECT_ID='th-ai-agent-467421';
const SHEET_ID='1NqfO6LWEFqMz9UxzdhKAAACFyu7fkujkCGRzBak4PA0';
const SM8_API_KEY=process.env.SM8_API_KEY || 'smk-4a8d4e-9a9f5d2eaa6ff97e-e7dbb3470854c95a';
const API='https://api.servicem8.com/api_1.0';

const auth=await google.auth.getClient({scopes:['https://www.googleapis.com/auth/spreadsheets']});
google.options({auth,headers:{'x-goog-user-project':PROJECT_ID}});
const sheets=google.sheets('v4');

// Resolve real sheetId for "Jobs"
const meta=await sheets.spreadsheets.get({spreadsheetId:SHEET_ID});
const jobsSheet=meta.data.sheets.find(s=>s.properties?.title==='Jobs');
if(!jobsSheet){ console.error('Jobs sheet not found'); process.exit(1); }
const SHEET_TAB_ID=jobsSheet.properties.sheetId;

// Helpers
async function sm8(path){
  for(let attempt=0;;attempt++){
    const r=await fetch(`${API}${path}`,{headers:{'X-Api-Key':SM8_API_KEY,'Accept':'application/json'}});
    if(r.status===429 || r.status>=500){
      const backoff=Math.min(2000*(attempt+1),15000);
      await new Promise(res=>setTimeout(res, backoff));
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

async function getAllUuidRows(){
  const g=await sheets.spreadsheets.values.get({spreadsheetId:SHEET_ID,range:'Jobs!E2:E'});
  const vals=g.data.values||[];
  const map=new Map();
  for(let i=0;i<vals.length;i++){
    const row=i+2;
    const uuid=String(vals[i]?.[0]||'').trim().toLowerCase();
    if(!uuid) continue;
    if(!map.has(uuid)) map.set(uuid,[]);
    map.get(uuid).push(row);
  }
  return map;
}

async function dedupeKeepLowest(rows){
  if(rows.length<=1) return rows[0]||null;
  rows.sort((a,b)=>a-b);
  const keep=rows[0];
  const dels=rows.slice(1).reverse().map(r=>({deleteDimension:{range:{sheetId:SHEET_TAB_ID,dimension:'ROWS',startIndex:r-1,endIndex:r}}}));
  for(let i=0;i<dels.length;i+=100){
    await sheets.spreadsheets.batchUpdate({spreadsheetId:SHEET_ID,requestBody:{requests:dels.slice(i,i+100)}});
  }
  return keep;
}

async function updateRow(n,vals){
  await sheets.spreadsheets.values.update({spreadsheetId:SHEET_ID,range:`Jobs!A${n}`,valueInputOption:'USER_ENTERED',requestBody:{values:[vals]}});
}
async function appendRow(vals){
  const r=await sheets.spreadsheets.values.append({spreadsheetId:SHEET_ID,range:'Jobs!A1',valueInputOption:'USER_ENTERED',insertDataOption:'INSERT_ROWS',requestBody:{values:[vals]}});
  const ur=r.data.updates?.updatedRange||''; const m=ur.match(/!A(\d+)/); return m?parseInt(m[1],10):-1;
}

// Main backfill — iterate all pages, no date filter
let page=1, touched=0, added=0, updated=0;
let uuidIndex=await getAllUuidRows();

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
      await updateRow(rows[0],vals);
      if(rows.length>1){
        const keep=await dedupeKeepLowest(rows);
        uuidIndex.set(uuid,[keep]);
      }
      updated++; touched++;
    }else{
      const newRow=await appendRow(vals);
      uuidIndex.set(uuid,[newRow]);
      added++; touched++;
    }

    if(touched%200===0) console.log(JSON.stringify({touched,added,updated,page}));
  }

  page++;
}

console.log(JSON.stringify({done:true,touched,added,updated,pages:page-1}));
