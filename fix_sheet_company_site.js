import {google} from 'googleapis';
import fetch from 'node-fetch';

const SHEET_ID='1NqfO6LWEFqMz9UxzdhKAAACFyu7fkujkCGRzBak4PA0';
const USER_PROJECT='th-ai-agent-467421';
const SM8_API_KEY=process.env.SM8_API_KEY || 'smk-4a8d4e-9a9f5d2eaa6ff97e-e7dbb3470854c95a';
const SM8_BASE='https://api.servicem8.com/api_1.0';

const auth=await google.auth.getClient({scopes:[
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/drive.readonly'
]});
google.options({auth,headers:{'x-goog-user-project':USER_PROJECT}});
const sheets=google.sheets('v4');

async function resolveCompanyAndSite(companyOrSiteUuid){
  if(!companyOrSiteUuid) return {company_uuid:null,company_name:'',site_uuid:null,site_name:''};
  const headers={'X-Api-Key':SM8_API_KEY,'Accept':'application/json'};
  const cRes=await fetch(`${SM8_BASE}/company/${companyOrSiteUuid}.json`,{headers});
  if(!cRes.ok) throw new Error(`company/${companyOrSiteUuid} ${cRes.status}`);
  const c=await cRes.json(); const head=c?.head_office_uuid||'';
  if(head && head.trim()){
    const hRes=await fetch(`${SM8_BASE}/company/${head}.json`,{headers});
    if(!hRes.ok) throw new Error(`head office ${head} ${hRes.status}`);
    const h=await hRes.json();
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
  // Read all rows (A:AI) so we can write AJ (site_uuid) too
  const read=await sheets.spreadsheets.values.get({
    spreadsheetId:SHEET_ID, range:'Jobs!A2:AI'
  });
  const rows=read.data.values||[];
  console.log(`Loaded ${rows.length} job rows`);

  // Prepare updates (only where we can resolve company/site)
  const updates=[];
  for(let i=0;i<rows.length;i++){
    const rowNum = i+2;                // 1-based, includes header
    const row   = rows[i]||[];
    const uuid          = (row[4]||'').trim();  // E
    const company_uuid0 = (row[10]||'').trim(); // K

    if(!uuid) continue;

    try{
      const r = await resolveCompanyAndSite(company_uuid0);
      // Write back: C(site_name), D(company_name), K(company_uuid=head office), AJ(site_uuid)
      updates.push({
        range: `Jobs!C${rowNum}:D${rowNum}`,
        values: [[ r.site_name || '', r.company_name || '' ]]
      });
      updates.push({
        range: `Jobs!K${rowNum}:K${rowNum}`,
        values: [[ r.company_uuid || '' ]]
      });
      updates.push({
        range: `Jobs!AJ${rowNum}:AJ${rowNum}`,
        values: [[ r.site_uuid || '' ]]
      });
    }catch(e){
      console.warn(`Row ${rowNum} uuid=${uuid} resolve error:`, e.message);
    }
  }

  // Batch writes in safe chunks (Google allows large batchUpdate, but we throttle by 200 ranges per call)
  const chunks = chunk(updates, 200);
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
