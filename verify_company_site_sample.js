import {google} from 'googleapis';

const SHEET_ID='1NqfO6LWEFqMz9UxzdhKAAACFyu7fkujkCGRzBak4PA0';
const USER_PROJECT='th-ai-agent-467421';

const auth=await google.auth.getClient({scopes:['https://www.googleapis.com/auth/spreadsheets.readonly']});
google.options({auth,headers:{'x-goog-user-project':USER_PROJECT}});
const sheets=google.sheets('v4');

function pick(indices, rows){ return indices.map(i => ({i, row: rows[i-2] || []})); }

(async()=>{
  // Check rows 2–10 and a few near where we saw updates (480–490)
  const ranges=['Jobs!A2:AJ10','Jobs!A480:AJ490'];
  const resp = await sheets.spreadsheets.values.batchGet({spreadsheetId:SHEET_ID, ranges});
  const sets = (resp.data.valueRanges||[]).flatMap(v => v.values||[]);
  // Build a faux row index list to print nicely
  const start = 2;
  console.log(`Checked ${sets.length} rows`);
  let bad=0;
  for (let idx=0; idx<sets.length; idx++){
    const rowIndex = start + idx;
    const r = sets[idx] || [];
    const siteName = r[2] || '';         // C
    const companyName = r[3] || '';      // D
    const companyUuid = r[10] || '';     // K
    const siteUuid = r[35] || '';        // AJ (0-based index)

    const issues = [];
    if (!companyName) issues.push('CompanyName blank');
    if (!companyUuid) issues.push('Company_UUID blank');
    if (siteName && siteName === companyName) issues.push('SiteName == CompanyName (swapped?)');
    if (!siteName && siteUuid) issues.push('Site uuid set but SiteName blank');
    if (issues.length){
      bad++;
      console.log(`Row ${rowIndex}: ${issues.join('; ')}`);
    }
  }
  if (!bad) console.log('Sample looks good ✅');
})();
