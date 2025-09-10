import {google} from 'googleapis';
import fetch from 'node-fetch';

const SHEET_ID='1NqfO6LWEFqMz9UxzdhKAAACFyu7fkujkCGRzBak4PA0';
const USER_PROJECT='th-ai-agent-467421';
const SM8_API_KEY=process.env.SM8_API_KEY || 'smk-4a8d4e-9a9f5d2eaa6ff97e-e7dbb3470854c95a';
const SM8_BASE='https://api.servicem8.com/api_1.0';

function sleep(ms){return new Promise(r=>setTimeout(r,ms));}
function chunk(arr,n){const out=[];for(let i=0;i<arr.length;i+=n)out.push(arr.slice(i,i+n));return out;}

async function sm8GetCompany(uuid){
  // Simple in-proc memo to minimize calls
  if(!sm8GetCompany.cache) sm8GetCompany.cache=new Map();
  const cache=sm8GetCompany.cache;
  if(cache.has(uuid)) return cache.get(uuid);

  const headers={'X-Api-Key':SM8_API_KEY,'Accept':'application/json'};
  let attempt=0;
  while(true){
    attempt++;
    const res = await fetch(`${SM8_BASE}/company/${uuid}.json`, {headers});
    if(res.status===429){
      const backoff = Math.min(20000, 800 * attempt); // 0.8s, 1.6s, …
      console.warn(`429 for ${uuid}. Backing off ${backoff}ms`);
      await sleep(backoff);
      continue;
    }
    if(!res.ok){
      const txt = await res.text().catch(()=> '');
      throw new Error(`company/${uuid}.json ${res.status} ${txt.slice(0,200)}`);
    }
    const data = await res.json();
    cache.set(uuid,data);
    return data;
  }
}

(async()=>{
  // 1) Auth to Sheets
  const auth=await google.auth.getClient({
    scopes:[
      'https://www.googleapis.com/auth/spreadsheets',
      'https://www.googleapis.com/auth/drive.readonly'
    ]
  });
  google.options({auth,headers:{'x-goog-user-project':USER_PROJECT}});
  const sheets=google.sheets('v4');

  // 2) Read Jobs rows (A:AI)
  const read=await sheets.spreadsheets.values.get({
    spreadsheetId:SHEET_ID, range:'Jobs!A2:AI'
  });
  const rows=read.data.values||[];
  console.log(`Loaded ${rows.length} job rows`);

  // Collect unique company_uuid (K) we need to resolve
  const needed = new Set();
  const rowInfo = [];
  for(let i=0;i<rows.length;i++){
    const rowNum=i+2;
    const row = rows[i]||[];
    const job_uuid = (row[4]||'').trim();   // E
    const comp_uuid= (row[10]||'').trim();  // K
    if(job_uuid && comp_uuid) needed.add(comp_uuid);
    rowInfo.push({rowNum,job_uuid,comp_uuid});
  }
  console.log(`Unique uuids to resolve: ${needed.size}`);

  // 3) Resolve uuids with throttling/backoff
  const hoMap = new Map(); // uuid -> {isSite, site:{uuid,name}, ho:{uuid,name}}
  let resolved=0, failed=0;
  for(const id of needed){
    try{
      const c = await sm8GetCompany(id);
      if(c?.head_office_uuid){
        // This id is a site; also fetch head office
        let hoName='';
        try{
          const ho = await sm8GetCompany(c.head_office_uuid);
          hoName = ho?.name || '';
        }catch{
          hoName = '';
        }
        hoMap.set(id,{
          isSite:true,
          site:{uuid:c?.uuid||id, name:c?.name||''},
          ho:{uuid:c?.head_office_uuid||'', name:hoName}
        });
      }else{
        // This id is a head office
        hoMap.set(id,{
          isSite:false,
          site:null,
          ho:{uuid:c?.uuid||id, name:c?.name||''}
        });
      }
      resolved++;
      if(resolved % 250 === 0) console.log(`Resolved ${resolved}/${needed.size}`);
      // polite pacing to avoid 429s
      await sleep(300); 
    }catch(e){
      console.warn(`Resolve failed for ${id}: ${e.message}`);
      failed++;
      await sleep(800);
    }
  }
  console.log(`Resolution done: ok=${resolved} failed=${failed}`);

  // 4) Build batched updates
  const updates=[];
  for(const {rowNum,job_uuid,comp_uuid} of rowInfo){
    if(!job_uuid || !comp_uuid) continue;
    const rec = hoMap.get(comp_uuid);
    if(!rec) continue;

    let site_name='', company_name='', write_company_uuid='', site_uuid='';

    if(rec.isSite){
      site_name = rec.site?.name || '';
      company_name = rec.ho?.name || '';
      write_company_uuid = rec.ho?.uuid || '';
      site_uuid = rec.site?.uuid || '';
    }else{
      site_name = '';
      company_name = rec.ho?.name || '';
      write_company_uuid = rec.ho?.uuid || '';
      site_uuid = '';
    }

    updates.push({range:`Jobs!C${rowNum}:D${rowNum}`, values:[[site_name, company_name]]});
    updates.push({range:`Jobs!K${rowNum}:K${rowNum}`, values:[[write_company_uuid]]});
    updates.push({range:`Jobs!AJ${rowNum}:AJ${rowNum}`, values:[[site_uuid]]});
  }
  console.log(`Prepared ${updates.length} range updates`);

  // 5) Write in chunks with throttle
  const groups = chunk(updates, 200);
  for(let i=0;i<groups.length;i++){
    await sheets.spreadsheets.values.batchUpdate({
      spreadsheetId:SHEET_ID,
      requestBody:{ data: groups[i], valueInputOption:'RAW' }
    });
    console.log(`Wrote chunk ${i+1}/${groups.length} (${groups[i].length} ranges)`);
    await sleep(1200);
  }
  console.log('Sheet correction complete (direct resolver).');
})().catch(e=>{console.error(e);process.exit(1);});
