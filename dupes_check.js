import {google} from 'googleapis';
const SHEET_ID='1NqfO6LWEFqMz9UxzdhKAAACFyu7fkujkCGRzBak4PA0';
const auth=await google.auth.getClient({scopes:['https://www.googleapis.com/auth/spreadsheets.readonly']});
google.options({auth,headers:{'x-goog-user-project':'th-ai-agent-467421'}});
const sheets=google.sheets('v4');
const r=await sheets.spreadsheets.values.get({spreadsheetId:SHEET_ID,range:'Jobs!E2:E'});
const vals=(r.data.values||[]).map((v,i)=>({row:i+2,uuid:String(v?.[0]||'').trim().toLowerCase()})).filter(x=>x.uuid);
const map=new Map(); for(const x of vals){ if(!map.has(x.uuid)) map.set(x.uuid,[]); map.get(x.uuid).push(x.row); }
const dup=[...map.entries()].filter(([u,rows])=>rows.length>1);
console.log(JSON.stringify({dup_count:dup.length,examples:dup.slice(0,5)}));
