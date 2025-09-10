import {google} from 'googleapis';

const PROJECT_ID='th-ai-agent-467421';
const SHEET_ID='1NqfO6LWEFqMz9UxzdhKAAACFyu7fkujkCGRzBak4PA0';

const auth=await google.auth.getClient({scopes:['https://www.googleapis.com/auth/spreadsheets']});
google.options({auth,headers:{'x-goog-user-project':PROJECT_ID}});
const sheets=google.sheets('v4');

const meta=await sheets.spreadsheets.get({spreadsheetId:SHEET_ID});
const jobsSheet=meta.data.sheets.find(s=>s.properties?.title==='Jobs');
if(!jobsSheet) { console.error('Jobs sheet not found'); process.exit(1); }
const sheetId=jobsSheet.properties.sheetId;

const get=await sheets.spreadsheets.values.get({spreadsheetId:SHEET_ID,range:'Jobs!E2:E'});
const vals=get.data.values||[];

const keepByUuid=new Map();
const deleteRows=[];

for(let i=0;i<vals.length;i++){
  const row=i+2;
  const raw=String(vals[i]?.[0]||'').trim();
  if(!raw) continue;
  if(raw.startsWith('ERR-')) { deleteRows.push(row); continue; }
  const uuid=raw.toLowerCase();
  const prev=keepByUuid.get(uuid);
  if(!prev){ keepByUuid.set(uuid,row); }
  else{
    const keep=Math.min(prev,row);
    const drop=Math.max(prev,row);
    keepByUuid.set(uuid,keep);
    deleteRows.push(drop);
  }
}

if(!deleteRows.length){ console.log('No duplicates or ERR rows to delete'); process.exit(0); }

deleteRows.sort((a,b)=>b-a);
const requests=[];
for(const r of deleteRows){
  requests.push({deleteDimension:{range:{sheetId,dimension:'ROWS',startIndex:r-1,endIndex:r}}});
  if(requests.length===100){
    await sheets.spreadsheets.batchUpdate({spreadsheetId:SHEET_ID,requestBody:{requests}});
    requests.length=0;
  }
}
if(requests.length){
  await sheets.spreadsheets.batchUpdate({spreadsheetId:SHEET_ID,requestBody:{requests}});
}

console.log(JSON.stringify({deleted:deleteRows.length}));
