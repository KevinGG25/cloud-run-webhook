import fs from 'fs';
import fetch from 'node-fetch';

const SM8_API_KEY = process.env.SM8_API_KEY;
if (!SM8_API_KEY) {
  console.error('Missing SM8_API_KEY in env');
  process.exit(1);
}

const BASE = 'https://api.servicem8.com/api_1.0';
const headers = { 'X-Api-Key': SM8_API_KEY, 'Accept': 'application/json' };

async function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

async function fetchPage(url) {
  for (let attempt=1; attempt<=5; attempt++) {
    const res = await fetch(url, { headers });
    if (res.status === 429) {
      const backoff = attempt * 2000;
      console.warn(`Rate limited (429). Sleeping ${backoff}ms...`);
      await sleep(backoff);
      continue;
    }
    if (!res.ok) throw new Error(`${url} ${res.status}`);
    return res.json();
  }
  throw new Error(`Failed after retries: ${url}`);
}

(async()=>{
  const all = [];
  let page=1;
  while(true){
    const url = `${BASE}/company.json?page=${page}&page_size=100`;
    console.log(`Fetching page ${page}...`);
    const data = await fetchPage(url);
    if (!Array.isArray(data) || data.length===0) break;
    all.push(...data);
    page++;
    await sleep(1000); // throttle
  }
  console.log(`Fetched ${all.length} companies/sites`);
  const out = { count: all.length, rows: all };
  fs.writeFileSync('companies_cache.json', JSON.stringify(out,null,2));
  console.log('Wrote companies_cache.json');
})();
