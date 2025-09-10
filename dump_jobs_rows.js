import {google} from 'googleapis';

const SHEET_ID='1NqfO6LWEFqMz9UxzdhKAAACFyu7fkujkCGRzBak4PA0';
const USER_PROJECT='th-ai-agent-467421';

const auth=await google.auth.getClient({scopes:['https://www.googleapis.com/auth/spreadsheets.readonly']});
google.options({auth,headers:{'x-goog-user-project':USER_PROJECT}});
const sheets=google.sheets('v4');

function fmt(rowNum, r){
  const siteName = r[2]||'';   // C
  const companyName = r[3]||'';// D
  const uuid = r[4]||'';       // E
  const companyUuid = r[10]||'';// K
  const siteUuid = r[35]||'';  // AJ
  return `${rowNum}\t${uuid}\tC:${siteName}\tD:${companyName}\tK:${companyUuid}\tAJ:${siteUuid}`;
}

(async()=>{
  const ranges=['Jobs!A2:AJ21','Jobs!A480:AJ490'];
  const resp = await sheets.spreadsheets.values.batchGet({spreadsheetId:SHEET_ID, ranges});
  const [r1,r2] = resp.data.valueRanges || [];
  console.log('--- Rows 2–21 ---');
  (r1?.values||[]).forEach((r,i)=>console.log(fmt(2+i,r)));
  console.log('--- Rows 480–490 ---');
  (r2?.values||[]).forEach((r,i)=>console.log(fmt(480+i,r)));
})();
