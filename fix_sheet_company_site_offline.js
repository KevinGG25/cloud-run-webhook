import fs from 'fs';
import {google} from 'googleapis';

const SHEET_ID='1NqfO6LWEFqMz9UxzdhKAAACFyu7fkujkCGRzBak4PA0';
const USER_PROJECT='th-ai-agent-467421';

if (!fs.existsSync('companies_cache.json')) {
  console.error('Missing companies_cache.json. Run build_sm8_company_cache.js first.');
  process.exit(1);
}

const cache = JSON.parse(fs.readFileSync('companies_cache.json','utf8'));
const cmap = cache.map || {};

const auth=await google.auth.getClient({scopes:[
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/drive.readonly'
]});
google.options({auth,headers:{'x-goog-user-project':USER_PROJECT}});
const sheets=google.sheets('v4');

function chunk(arr,n){const out=[];for(let i=0;i<arr.length;i+=n) out.push(arr.slice(i,i+n));return out;}
function sleep(ms){return new Promise(r=>setTimeout(r,ms));}

function resolveFromMap(companyOrSiteUuid){
  if(!companyOrSiteUuid) return {company_uuid:null,company_name:'',site_uuid:null,site_name:''};
  const c = cmap[companyOrSiteUuid];
  if(!c){ // unknown: treat as head office
    return {company_uuid:companyOrSiteUuid,company_name:'',site_uuid:null,site_name:''};
  }
  const head = (c.head_office_uuid||'').trim();
  if (head) {
    const h = cmap[head];
    return {
      company_uuid: head,
      company_name: h?.name || '',
      site_uuid: c.uuid,
      site_name: c.name || ''
    };
  }
  return {
    company_uuid: c.uuid,
    company_name: c.name || '',
    site_uuid: null,
    site_name: ''
  };
}

(async()=>{
  // 1) Ensure AJ header exists
  const meta = await sheets.spreadsheets.get({ spreadsheetId: SHEET_ID });
  const jobsSheet = meta.data.sheets.find(s => s.properties.title === 'Jobs');
  const cols = jobsSheet?.properties?.gridProperties?.columnCount || 35;
  // If current columns < 36 (AJ=36), extend columns
  if (cols < 36) {
    await sheets.spreadsheets.batchUpdate({
      spreadsheetId: SHEET_ID,
      requestBody: {
        requests: [{
          updateSheetProperties: {
            properties: {
              sheetId: jobsSheet.properties.sheetId,
              gridProperties: { columnCount: 36 }
            },
            fields: 'gridProperties.columnCount'
          }
        }]
      }
    });
  }
  // Set AJ1 header
  await sheets.spreadsheets.values.update({
    spreadsheetId: SHEET_ID,
    range: 'Jobs!AJ1:AJ1',
    valueInputOption: 'RAW',
    requestBody: { values: [['site_uuid']] }
  });

  // 2) Read the needed columns once
  const read = await sheets.spreadsheets.values.batchGet({
    spreadsheetId: SHEET_ID,
    ranges: ['Jobs!C2:K', 'Jobs!AJ2:AJ', 'Jobs!E2:E'] // C..K (we’ll update C,D,K), AJ (site_uuid), E (uuid)
  });

  const rangeCtoK = (read.data.valueRanges[0].values||[]);
  const rangeAJ   = (read.data.valueRanges[1].values||[]);
  const rangeE    = (read.data.valueRanges[2].values||[]);

  const updates = [];
  let toWrite = 0;

  const rowCount = Math.max(rangeE.length, rangeCtoK.length);
  for (let i=0; i<rowCount; i++) {
    const rowNum = i + 2; // header offset
    const uuid = (rangeE[i]?.[0]||'').trim();       // job uuid (E)
    if (!uuid) continue;

    const C = (rangeCtoK[i]?.[0]||'').trim();       // site_name
    const D = (rangeCtoK[i]?.[1]||'').trim();       // company_name
    const K = (rangeCtoK[i]?.[8]||'').trim();       // company_uuid (current)
    const AJ = (rangeAJ[i]?.[0]||'').trim();        // site_uuid

    const resolved = resolveFromMap(K);
    // Only update if something differs or missing
    const needC = (C !== (resolved.site_name||''));
    const needD = (D !== (resolved.company_name||''));
    const needK = (K !== (resolved.company_uuid||''));
    const needAJ= (AJ !== (resolved.site_uuid||''));

    if (needC || needD) {
      updates.push({ range: `Jobs!C${rowNum}:D${rowNum}`, values: [[ resolved.site_name||'', resolved.company_name||'' ]] });
      toWrite++;
    }
    if (needK) {
      updates.push({ range: `Jobs!K${rowNum}:K${rowNum}`, values: [[ resolved.company_uuid || '' ]] });
      toWrite++;
    }
    if (needAJ) {
      updates.push({ range: `Jobs!AJ${rowNum}:AJ${rowNum}`, values: [[ resolved.site_uuid || '' ]] });
      toWrite++;
    }
  }

  console.log(`Prepared ${toWrite} range updates`);

  // 3) Write in chunks to respect Sheets quota
  const chunks = chunk(updates, 200); // 200 range updates per call
  for (let c=0; c<chunks.length; c++) {
    const part = chunks[c];
    await sheets.spreadsheets.values.batchUpdate({
      spreadsheetId: SHEET_ID,
      requestBody: { data: part, valueInputOption:'RAW' }
    });
    console.log(`Wrote chunk ${c+1}/${chunks.length} (${part.length} ranges)`);
    await sleep(1100); // ~1.1s between batchUpdate calls
  }

  console.log('Sheet correction complete (offline cache method).');
})();
