import fs from 'fs';
import fetch from 'node-fetch';

const SM8_API_KEY = process.env.SM8_API_KEY;
if (!SM8_API_KEY) {
  console.error('Missing SM8_API_KEY in env'); process.exit(1);
}
const BASE = 'https://api.servicem8.com/api_1.0';
const headers = { 'X-Api-Key': SM8_API_KEY, 'Accept': 'application/json' };

const META_FILE = 'companies_cache.meta.json';
const OUT_FILE  = 'companies_cache.ndjson';

function loadMeta() {
  try { return JSON.parse(fs.readFileSync(META_FILE, 'utf8')); }
  catch { return { nextPage: 1, count: 0, done: false }; }
}
function saveMeta(meta) {
  fs.writeFileSync(META_FILE, JSON.stringify(meta, null, 2));
}

async function sleep(ms){ return new Promise(r=>setTimeout(r,ms)); }

async function fetchPage(url) {
  for (let attempt=1; attempt<=7; attempt++) {
    const res = await fetch(url, { headers });
    if (res.status === 429) {
      const backoff = Math.min(15000, attempt * 2000);
      console.warn(`429 rate limited. Sleeping ${backoff}ms…`);
      await sleep(backoff);
      continue;
    }
    if (!res.ok) throw new Error(`${url} ${res.status}`);
    return res.json();
  }
  throw new Error(`Failed after retries: ${url}`);
}

(async()=>{
  const meta = loadMeta();
  const out = fs.createWriteStream(OUT_FILE, { flags: 'a' });

  let page = meta.nextPage || 1;
  let total = meta.count || 0;

  console.log(`Starting at page ${page}, already wrote ${total} rows`);

  while (true) {
    const url = `${BASE}/company.json?page=${page}&page_size=100`;
    const rows = await fetchPage(url);
    if (!Array.isArray(rows) || rows.length === 0) {
      console.log('No more pages. Done.');
      meta.done = true; saveMeta(meta);
      break;
    }

    // Write only the fields we need (keeps file small)
    for (const r of rows) {
      const slim = {
        uuid: r?.uuid || null,
        name: r?.name || '',
        head_office_uuid: r?.head_office_uuid || null
      };
      out.write(JSON.stringify(slim) + '\n');
      total++;
    }

    meta.nextPage = page + 1;
    meta.count = total;
    saveMeta(meta);

    console.log(`Page ${page}: wrote ${rows.length} (total ${total})`);
    page++;
    await sleep(900); // throttle to be nice to the API
  }

  out.end();
})();
