import fetch from 'node-fetch';

const SM8_BASE = 'https://api.servicem8.com/api_1.0';
const DEFAULT_SM8_API_KEY = 'smk-4a8d4e-9a9f5d2eaa6ff97e-e7dbb3470854c95a'; // Kevin's local default

function getApiKey(explicit) {
  return (
    explicit ||
    process.env.SM8_API_KEY ||
    process.env.SERVICE_M8_API_KEY ||
    process.env.SERVICEM8_API_KEY ||
    DEFAULT_SM8_API_KEY
  );
}

/**
 * Resolve whether a UUID from a Job points to a Site or a Head Office.
 * If it's a Site (has head_office_uuid), also fetch the head office.
 *
 * Returns:
 * {
 *   company_uuid, company_name,  // always the HEAD OFFICE
 *   site_uuid,    site_name      // null/'' if job links to head office only
 * }
 */
export async function resolveCompanyAndSite({ apiKey, companyOrSiteUuid }) {
  const key = getApiKey(apiKey);
  if (!companyOrSiteUuid) {
    return { company_uuid: null, company_name: '', site_uuid: null, site_name: '' };
  }

  const headers = { 'X-Api-Key': key, 'Accept': 'application/json' };

  // Fetch the record (could be a site or a head office)
  const cRes = await fetch(`${SM8_BASE}/company/${companyOrSiteUuid}.json`, { headers });
  if (!cRes.ok) throw new Error(`SM8 company/${companyOrSiteUuid} status ${cRes.status}`);
  const c = await cRes.json();

  const name = c?.name || '';
  const head = c?.head_office_uuid;

  // If head_office_uuid exists => this record is a Site
  if (head && typeof head === 'string' && head.trim()) {
    const hRes = await fetch(`${SM8_BASE}/company/${head}.json`, { headers });
    if (!hRes.ok) throw new Error(`SM8 head office ${head} status ${hRes.status}`);
    const h = await hRes.json();

    return {
      company_uuid: h?.uuid || head,
      company_name: h?.name || '',
      site_uuid: c?.uuid || companyOrSiteUuid,
      site_name: name
    };
  }

  // Otherwise this record is the head office
  return {
    company_uuid: c?.uuid || companyOrSiteUuid,
    company_name: name,
    site_uuid: null,
    site_name: ''
  };
}
