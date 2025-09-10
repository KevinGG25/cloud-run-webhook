import {Firestore} from '@google-cloud/firestore';

const db = new Firestore();

/**
 * Upsert a denormalized job document and (optionally) related subcollections.
 * Collection: jobs/{uuid}
 */
export async function upsertJobAndRelated({
  job, company, queue, invoice,
  materials = [], contacts = [], allocations = [], activities = [], tasks = []
}) {
  if (!job?.uuid) throw new Error('job.uuid required');

  const now = new Date().toISOString();
  const docRef = db.collection('jobs').doc(String(job.uuid));

  // Denormalized job doc (mirrors your Jobs tab mapping)
  const jobDoc = {
    generated_job_id: job.generated_job_id ?? null,
    purchase_order_number: job.purchase_order_number ?? '',
    site_name: job.site_name ?? '',               // C SiteName
    company_name: company?.name ?? '',            // D CompanyName
    uuid: job.uuid,
    job_description: job.job_description ?? '',
    job_address: job.job_address ?? '',
    geo_city: job.geo_city ?? '',
    geo_state: job.geo_state ?? '',
    geo_postcode: job.geo_postcode ?? '',
    company_uuid: job.company_uuid ?? '',
    queue_name: queue?.name ?? '',
    queue_uuid: queue?.uuid ?? '',
    badges: (job.badges ?? '').toString(),
    ready_to_invoice: !!job.ready_to_invoice,
    ready_to_invoice_stamp: job.ready_to_invoice_stamp ?? '',
    status: job.status ?? '',
    quote_date: job.quote_date ?? '',             // your “Job Creation Date”
    work_order_date: job.work_order_date ?? '',
    completion_date: job.completion_date ?? '',
    total_invoice_amount: job.total_invoice_amount ?? '',
    edit_date: job.edit_date ?? '',
    jobCreated_date: job.jobCreated_date ?? '',
    job_invoice_number: job.job_invoice_number ?? '',
    subtotal_price: job.subtotal_price ?? '',
    total_tax_price: job.total_tax_price ?? '',
    total_price: job.total_price ?? '',
    unsuccessful_date: job.unsuccessful_date ?? '',
    work_done_description: job.work_done_description ?? '',
    next_booking_date_extended: job.next_booking_date_extended ?? '',
    next_booking_date: job.next_booking_date ?? '',
    next_booking_time: job.next_booking_time ?? '',
    payment_method: job.payment_method ?? '',
    booked_by_name: job.booked_by_name ?? '',
    badges_uuid: job.badges_uuid ?? '',
    // helpful denorms for sidebar & queries
    company: company ?? null,
    queue: queue ?? null,
    first_invoice: invoice ?? null,
    updated_at: now
  };

  // Batch job
  const batch = db.batch();
  batch.set(docRef, jobDoc, { merge: true });

  // Subcollections (mirror your other tabs)
  const pushArray = (arr, sub) => {
    for (const item of arr) {
      const id = String(item?.uuid || item?.id || db.collection('_').doc().id);
      batch.set(
        docRef.collection(sub).doc(id),
        { ...item, parent_uuid: job.uuid, updated_at: now },
        { merge: true }
      );
    }
  };
  pushArray(materials,   'materials');
  pushArray(contacts,    'contacts');
  pushArray(allocations, 'allocations');
  pushArray(activities,  'activities');
  pushArray(tasks,       'tasks');

  await batch.commit();

  // Debug log for quick verification
  console.log('UPSERT WRITTEN:', {
    uuid: job.uuid,
    site_name: job.site_name,
    company_name: company?.name
  });

  return { ok: true, id: job.uuid };
}
