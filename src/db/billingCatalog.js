import { db } from './db';
import billingCodes from '../data/billingCodes.json';
import { assignBillingCode } from '../utils/billingCatalogCodes.js';

export function saveBillingCatalogRecords(catalog, changes, { update = false } = {}) {
    const table = db[catalog];
    return db.transaction('rw', table, async () => {
        const records = await table.toArray();
        const byId = new Map(records.map(record => [record.id, record]));
        for (const change of changes) {
            const previous = byId.get(change.id);
            if (update && !previous) throw new Error('The record no longer exists.');
            const record = { ...change };
            record.code = assignBillingCode(record, previous, billingCodes[catalog], records);
            record.id = await table.put(update ? { ...previous, ...record } : record);
            if (previous) records[records.indexOf(previous)] = record;
            else records.push(record);
            byId.set(record.id, record);
        }
    });
}
