import {google} from 'googleapis';
import fetch from 'node-fetch';

const PROJECT_ID='th-ai-agent-467421';
const SHEET_ID='1NqfO6LWEFqMz9UxzdhKAAACFyu7fkujkCGRzBak4PA0';
const SM8_API_KEY=process.env.SM8_API_KEY || 'smk-4a8d4e-9a9f5d2eaa6ff97e-e7dbb3470854c95a';
const SINCE=process.env.SINCE || '2025-08-01T00:00:00Z';
const API='https://api.servicem8.com/api_1.0';

const auth=await google.auth.getClient({scopes:['https://www.googleapis.com/auth/spreadsheets']});
google.options({auth,headers:{'x-goog-user-project':PROJECT_ID}});
const sheets=google.sheets('v4');

const meta=await sheets.spreadsheets.get({spreadsheetId:SHEET_ID});
const jobsSheet=meta.data.sheets.find(s=>s.properties?.title==='Jobs');
if(!jobsSheet) { console.error('Jobs sheet not found'); process.exit(1); }
const SHEET_TAB_ID=jobsSheet.properties.sheetId;

async function sm8(path){
  const r=await fetch(`${API}${path}`,{headers:{'X-Api-Key':SM8_API_KEY,'Accept':'application/json'}});
  if(!r.ok) throw new Error(`${path} -> ${r.status}`);
  return r.json();
}

function row(job, company, queue, invoice) {
  return [
    job.generated_job_id,                 // A generated_job_id
    job.purchase_order_number || '',      // B
    job.site_name || '',                  // C  ← SiteName goes here
    company?.name || '',                  // D  ← CompanyName goes here
    job.uuid,                             // E
    job.job_description || '',            // F
    job.job_address || '',                // G
    job.geo_city || '',                   // H
    job.geo_state || '',                  // I
    job.geo_postcode || '',               // J
    job.company_uuid || '',               // K
    queue?.name || '',                    // L  QueueName
    queue?.uuid || '',                    // M  queue_uuid
    (job.badges || '').toString(),        // N
    job.ready_to_invoice ? 1 : 0,         // O
    job.ready_to_invoice_stamp || '',     // P
    job.status || '',                     // Q
    job.quote_date || '',                 // R
    job.work_order_date || '',            // S
    job.completion_date || '',            // T
    job.total_invoice_amount || '',       // U
    job.edit_date || '',                  // V
    job.jobCreated_date || '',            // W
    job.job_invoice_number || '',         // X
    job.subtotal_price || '',             // Y
    job.total_tax_price || '',            // Z
    job.total_price || '',                // AA
    job.unsuccessful_date || '',          // AB
    job.work_done_description || '',      // AC
    job.next_booking_date_extended || '', // AD
    job.next_booking_date || '',          // AE
    job.next_booking_time || '',          // AF
    job.payment_method || '',             // AG
    job.booked_by_name || '',             // AH
    job.badges_uuid || ''                 // AI
  ];
}
async function findRows(uuid){
  const norm=String(uuid).trim().toLowerCase();
  const g=await sheets.spreadsheets.values.get({spreadsheetId:SHEET_ID,range:'Jobs!E2:E'});
  const vals=g.data.values||[]; const rows=[];
  for(let i=0;i<vals.length;i++){ const v=String(vals[i]?.[0]||'').trim().toLowerCase(); if(v===norm) rows.push(i+2); }
  return rows;
}

async function updateRow(n,vals){
  await sheets.spreadsheets.values.update({spreadsheetId:SHEET_ID,range:`Jobs!A${n}`,valueInputOption:'USER_ENTERED',requestBody:{values:[vals]}});
}

async function appendRow(vals){
  const r=await sheets.spreadsheets.values.append({spreadsheetId:SHEET_ID,range:'Jobs!A1',valueInputOption:'USER_ENTERED',insertDataOption:'INSERT_ROWS',requestBody:{values:[vals]}});
  const ur=r.data.updates?.updatedRange||''; const m=ur.match(/!A(\d+)/); return m?parseInt(m[1],10):-1;
}

async function dedupeKeepLowest(rows){
  if(rows.length<=1) return rows[0]||null;
  rows.sort((a,b)=>a-b);
  const keep=rows[0]; const dels=rows.slice(1).reverse();
  const requests=dels.map(r=>({deleteDimension:{range:{sheetId:SHEET_TAB_ID,dimension:'ROWS',startIndex:r-1,endIndex:r}}}));
  for(let i=0;i<requests.length;i+=100){
    await sheets.spreadsheets.batchUpdate({spreadsheetId:SHEET_ID,requestBody:{requests:requests.slice(i,i+100)}});
  }
  return keep;
}

function iso(s){ return new Date(s||0).toISOString(); }

let page=1, touched=0, added=0, updated=0;
for(;;){
  const jobs=await sm8(`/job.json?page=${page}&page_size=200`);
  if(!Array.isArray(jobs)||jobs.length===0) break;
  for(const j of jobs){
    if(!j?.uuid) continue;
    if(iso(j.edit_date)<SINCE) continue;

    let company={}, queue={}, invoice={};
    try{ if(j.company_uuid) company=await sm8(`/company/${encodeURIComponent(j.company_uuid)}.json`);}catch{}
    try{ if(j.queue_uuid) queue=await sm8(`/queue/${encodeURIComponent(j.queue_uuid)}.json`);}catch{}
    try{ const inv=await sm8(`/invoice.json?job_uuid=${encodeURIComponent(j.uuid)}`); if(Array.isArray(inv)&&inv.length) invoice=inv[0]; }catch{}

    const vals=row(j,company,queue,invoice);
    const rows=await findRows(j.uuid);
    if(rows?.length){
      await updateRow(rows[0],vals);
      if(rows.length>1){ const keep=await dedupeKeepLowest(rows); if(keep!==rows[0]) await updateRow(keep,vals); }
      updated++; touched++;
    }else{
      const newRow=await appendRow(vals);
      const post=await findRows(j.uuid);
      if(post.length>1){ const keep=await dedupeKeepLowest(post); if(keep!==newRow) await updateRow(keep,vals); }
      added++; touched++;
    }
    if(touched%100===0) console.log(JSON.stringify({touched,added,updated}));
  }
  page++;
}
console.log(JSON.stringify({done:true,touched,added,updated,since:SINCE}));
