import fetch from 'node-fetch';
import {upsertJobAndRelated} from './firestore_upsert.js';

const SM8_API_KEY = process.env.SM8_API_KEY;
if (!SM8_API_KEY) throw new Error('Set SM8_API_KEY in env');

async function fetchOneJob() {
  const res = await fetch('https://api.servicem8.com/api_1.0/job.json?page=1&page_size=1', {
    headers: {'X-Api-Key': SM8_API_KEY, 'Accept':'application/json'}
  });
  if (!res.ok) throw new Error('ServiceM8 HTTP '+res.status);
  const arr = await res.json();
  if (!Array.isArray(arr) || arr.length === 0) throw new Error('No jobs found');
  return arr[0];
}

async function maybeFetchCompany(uuid) {
  if (!uuid) return null;
  const res = await fetch(`https://api.servicem8.com/api_1.0/company/${uuid}.json`, {
    headers: {'X-Api-Key': SM8_API_KEY, 'Accept':'application/json'}
  });
  if (!res.ok) return null;
  return await res.json();
}

async function maybeFetchQueue(uuid) {
  if (!uuid) return null;
  const res = await fetch(`https://api.servicem8.com/api_1.0/queue/${uuid}.json`, {
    headers: {'X-Api-Key': SM8_API_KEY, 'Accept':'application/json'}
  });
  if (!res.ok) return null;
  return await res.json();
}

async function maybeFetchInvoice(job_uuid) {
  const res = await fetch(`https://api.servicem8.com/api_1.0/invoice.json?job_uuid=${encodeURIComponent(job_uuid)}&page=1&page_size=1`, {
    headers: {'X-Api-Key': SM8_API_KEY, 'Accept':'application/json'}
  });
  if (!res.ok) return null;
  const js = await res.json();
  return Array.isArray(js) && js[0] ? js[0] : null;
}

(async () => {
  const job = await fetchOneJob();
  const [company, queue, invoice] = await Promise.all([
    maybeFetchCompany(job.company_uuid),
    maybeFetchQueue(job.queue_uuid),
    maybeFetchInvoice(job.uuid)
  ]);

  const result = await upsertJobAndRelated({job, company, queue, invoice});
  console.log('UPSERT_OK', result);
})();
