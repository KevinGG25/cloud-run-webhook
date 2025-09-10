import {google} from 'googleapis';
import fetch from 'node-fetch';

const SHEET_ID='1NqfO6LWEFqMz9UxzdhKAAACFyu7fkujkCGRzBak4PA0';
const USER_PROJECT='th-ai-agent-467421';
const START=2, END=21;

const SM8_API_KEY = process.env.SM8_API_KEY;
if(!SM8_API_KEY){ console.error('SM8_API_KEY not set'); process.exit(1); }

const BASE='https://api.servicem8.com/api_1.0';
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));

const auth = await google.auth.getClient({
  scopes:['https://www.googleapis.com/auth/spreadsheets','https://www.googleapis.com/auth/drive.readonly']
});
google.options({auth,headers:{'x-goog-user-project':USER_PROJECT}});
const sheets = google.sheets('v4');

async function fetchJSON(url){
  for(let a=1;a<=6;a++){
    const r = await fetch(url, { headers:{
      'X-Api-Key': SM8_API_KEY,
      'Accept':'application/json'
    }});
    if (r.status===429){ await sleep(500*a); continue; }
    const txt = await r.text();
    if (!r.ok) throw new Error(`${url} ${r.status} ${txt.slice(0,160)}`);
    try { return JSON.parse(txt); } catch { throw new Error(`${url} bad JSON`); }
  }
  throw new Error(`Retries exhausted ${url}`);
}

async function resolveCompanyAndSite(companyOrSiteUuid){
  if (!companyOrSiteUuid) return {company_uuid:'',company_name:'',site_uuid:'',site_name:''};
  const c = await fetchJSON(`${BASE}/company/${companyOrSiteUuid}.json`);
  const head = (c?.head_office_uuid||'').trim();
  if (head){
    const h = await fetchJSON(`${BASE}/company/${head}.json`);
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
    site_uuid: '',
    site_name: ''
  };
}

async function ensureSiteHeader(){
  const r = await sheets.spreadsheets.values.get({spreadsheetId:SHEET_ID,range:'Jobs!AJ1:AJ1'});
  const v = r.data.values?.[0]?.[0]||'';
  if (v!=='site_uuid'){
    await sheets.spreadsheets.values.update({
      spreadsheetId:SHEET_ID, range:'Jobs!AJ1:AJ1', valueInputOption:'RAW',
      requestBody:{ values: [['site_uuid']] }
    });
  }
}

(async()=>{
  await ensureSiteHeader();

  const get = await sheets.spreadsheets.values.get({
    spreadsheetId:SHEET_ID, range:`Jobs!A${START}:AJ${END}`
  });
  const rows = get.data.values || [];

  const updates=[];
  for (let i=0;i<rows.length;i++){
    const rowNum = START+i;
    const r = rows[i]||[];
    const job_uuid = (r[4]||'').trim();   // E
    const k_uuid   = (r[10]||'').trim();  // K (company_uuid as stored now)
    if (!job_uuid){ continue; }
    if (!k_uuid){ console.log(`Row ${rowNum} uuid=${job_uuid}: no company_uuid in K — skipping`); continue; }

    try{
      const x = await resolveCompanyAndSite(k_uuid);
      updates.push({ range:`Jobs!C${rowNum}:D${rowNum}`,  values:[[x.site_name||'', x.company_name||'']] });
      updates.push({ range:`Jobs!K${rowNum}:K${rowNum}`,  values:[[x.company_uuid||'']] });
      updates.push({ range:`Jobs!AJ${rowNum}:AJ${rowNum}`,values:[[x.site_uuid||'']] });
      console.log(`Row ${rowNum} ok -> site="${x.site_name}" company="${x.company_name}"`);
    }catch(e){
      console.log(`Row ${rowNum} uuid=${job_uuid} failed: ${e.message}`);
    }
    await sleep(120);
  }

  if (updates.length){
    await sheets.spreadsheets.values.batchUpdate({
      spreadsheetId:SHEET_ID, requestBody:{ data: updates, valueInputOption:'RAW' }
    });
    console.log(`Wrote ${updates.length} ranges.`);
  }else{
    console.log('No updates prepared.');
  }
  console.log('Targeted fix complete ✅');
})();
