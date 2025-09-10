import {google} from 'googleapis';

const PROJECT='th-ai-agent-467421';
const JOBS_ID='1NqfO6LWEFqMz9UxzdhKAAACFyu7fkujkCGRzBak4PA0';             // Jobs
const MASTER_ID='1QpVPnzNb2yej3LuSIv3-Pvz2ww85aQ9CwA6tRwiCH9s';            // Master Companies (name/uuid/head office uuid)
const MASTER_RANGE='A1:D'; // [Active, name, uuid, head office uuid]

const auth = await google.auth.getClient({
  scopes:[
    'https://www.googleapis.com/auth/spreadsheets',
    'https://www.googleapis.com/auth/drive.readonly'
  ]
});
google.options({auth, headers:{'x-goog-user-project':PROJECT}});
const sheets = google.sheets('v4');

const sleep = ms => new Promise(r=>setTimeout(r,ms));

function chunk(arr, n){ const out=[]; for(let i=0;i<arr.length;i+=n) out.push(arr.slice(i,i+n)); return out; }

function idx(col){ // 0-based index helper
  // C=2, D=3, E=4, K=10, AJ=35
  const map={C:2,D:3,E:4,K:10,AJ:35};
  return map[col];
}

function clean(s){ return (s??'').toString().trim(); }

async function loadMaster(){
  const r = await sheets.spreadsheets.values.get({spreadsheetId:MASTER_ID, range:MASTER_RANGE});
  const rows = r.data.values || [];
  if (!rows.length) throw new Error('Master Companies is empty');
  const header = rows[0].map(h=>h.toLowerCase());
  const iActive = header.indexOf('active');
  const iName   = header.indexOf('name');
  const iUuid   = header.indexOf('uuid');
  const iHoUuid = header.indexOf('head office uuid');
  if (iName<0 || iUuid<0 || iHoUuid<0) throw new Error(`Master header missing. Found: ${rows[0].join(', ')}`);

  const headOffices = new Map(); // company_uuid -> {name}
  const sites = new Map();       // site_uuid -> {name, head}

  for (let i=1;i<rows.length;i++){
    const row = rows[i]||[];
    const name = clean(row[iName]);
    const uuid = clean(row[iUuid]);
    const ho   = clean(row[iHoUuid]);
    if (!uuid) continue;

    // optional: respect "Active" if present
    if (iActive>=0 && clean(row[iActive]).toLowerCase()==='false') continue;

    if (ho){ // this is a site
      sites.set(uuid, {name, head: ho});
    }else{   // this is a head office (company)
      headOffices.set(uuid, {name});
    }
  }
  return {headOffices, sites};
}

async function ensureSiteHeader(){
  const r = await sheets.spreadsheets.values.get({spreadsheetId:JOBS_ID, range:'Jobs!AJ1:AJ1'});
  const val = r.data.values?.[0]?.[0] || '';
  if (val !== 'site_uuid'){
    await sheets.spreadsheets.values.update({
      spreadsheetId:JOBS_ID,
      range:'Jobs!AJ1:AJ1',
      valueInputOption:'RAW',
      requestBody:{ values: [['site_uuid']] }
    });
  }
}

async function loadJobsRows(){
  // Grab a big range; Google will only return used rows
  const r = await sheets.spreadsheets.values.get({spreadsheetId:JOBS_ID, range:'Jobs!A2:AJ20000'});
  return r.data.values || [];
}

function buildUpdates(rows, startRowIndex, headOffices, sites){
  // startRowIndex is the sheet row number of rows[0] (A2 -> startRowIndex=2)
  const updates = [];
  let countSite=0, countCompany=0, notFound=0;

  for (let i=0;i<rows.length;i++){
    const row = rows[i] || [];
    const rowNum = startRowIndex + i;

    const companyUuidCell = clean(row[idx('K')]); // column K
    if (!companyUuidCell) continue;

    const site = sites.get(companyUuidCell);
    if (site){
      // Site UUID currently in K -> move to AJ; set K to head office; fill names
      const ho = headOffices.get(site.head);
      const companyName = ho?.name || '';
      const siteName = site.name || '';
      updates.push({range:`Jobs!C${rowNum}:D${rowNum}`,  values:[[siteName, companyName]]});
      updates.push({range:`Jobs!K${rowNum}:K${rowNum}`,  values:[[site.head]]});
      updates.push({range:`Jobs!AJ${rowNum}:AJ${rowNum}`,values: [[companyUuidCell]]});
      countSite++;
      continue;
    }

    const ho = headOffices.get(companyUuidCell);
    if (ho){
      // Already a head office/company UUID
      const companyName = ho.name || '';
      // Only write if different to avoid churn
      const currentCompany = clean(row[idx('D')]);
      const currentSite = clean(row[idx('C')]);
      const desiredSite = '';
      if (currentCompany !== companyName || currentSite !== '' || clean(row[idx('AJ')]) !== ''){
        updates.push({range:`Jobs!C${rowNum}:D${rowNum}`,  values:[[desiredSite, companyName]]});
        updates.push({range:`Jobs!AJ${rowNum}:AJ${rowNum}`,values: [['']]});
      }
      countCompany++;
      continue;
    }

    // Not found in master – leave unchanged
    notFound++;
  }
  return {updates, countSite, countCompany, notFound};
}

async function main(){
  await ensureSiteHeader();

  console.log('Loading Master Companies…');
  const {headOffices, sites} = await loadMaster();
  console.log(`Master loaded: ${headOffices.size} companies, ${sites.size} sites`);

  console.log('Loading Jobs rows…');
  const rows = await loadJobsRows();
  const startRow = 2; // because we started at A2
  console.log(`Jobs rows loaded: ${rows.length}`);

  const {updates, countSite, countCompany, notFound} = buildUpdates(rows, startRow, headOffices, sites);
  console.log(`To write: ${updates.length} ranges (sites fixed: ${countSite}, companies clean: ${countCompany}, not-found: ${notFound})`);

  if (!updates.length){
    console.log('Nothing to update.');
    return;
  }

  // Write in safe chunks with retries
  const groups = chunk(updates, 200);
  for (let i=0;i<groups.length;i++){
    for (let attempt=1; attempt<=4; attempt++){
      try{
        await sheets.spreadsheets.values.batchUpdate({
          spreadsheetId:JOBS_ID,
          requestBody:{ data: groups[i], valueInputOption:'RAW' }
        });
        console.log(`Wrote chunk ${i+1}/${groups.length} (${groups[i].length} ranges)`);
        break;
      }catch(e){
        console.warn(`Chunk ${i+1} attempt ${attempt} failed -> ${(e?.response?.status)||e.code||e.message}`);
        if (attempt===4) throw e;
        await sleep(1000*attempt);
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
