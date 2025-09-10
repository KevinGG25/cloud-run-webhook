import {google} from 'googleapis';
const SHEET_ID='1NqfO6LWEFqMz9UxzdhKAAACFyu7fkujkCGRzBak4PA0';
const auth=await google.auth.getClient({scopes:['https://www.googleapis.com/auth/spreadsheets']});
google.options({auth,headers:{'x-goog-user-project':'th-ai-agent-467421'}});
const sheets=google.sheets('v4');
const resp=await sheets.spreadsheets.values.get({spreadsheetId:SHEET_ID,range:'Jobs!E2:E'});
const vals=resp.data.values||[];
const bad=[];for(let i=0;i<vals.length;i++){const v=String(vals[i]?.[0]||'').trim();if(v.startsWith('ERR-'))bad.push(i+2);}
if(!bad.length){console.log('No ERR rows');process.exit(0);}
bad.sort((a,b)=>b-a);
const requests=bad.map(r=>({deleteDimension:{range:{sheetId:0,dimension:'ROWS',startIndex:r-1,endIndex:r}}}));
await sheets.spreadsheets.batchUpdate({spreadsheetId:SHEET_ID,requestBody:{requests}});
console.log(`Deleted ${bad.length} ERR rows`);
