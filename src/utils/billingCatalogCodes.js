import { resolveBillingRecord } from './resolveBillingRecord.js';

const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

function normalizeCode(code) {
    return typeof code === 'string' ? code.trim().toUpperCase() : '';
}

export function billingCodeRecords(aliases, records) {
    const entries = new Map(Object.entries(aliases).map(([code, reference]) => [
        code, resolveBillingRecord(reference, records),
    ]));
    for (const record of records) {
        const code = normalizeCode(record.code);
        if (/^[A-Z]{3}$/.test(code) && (!entries.get(code) || typeof aliases[code] === 'string')) {
            entries.set(code, record);
        }
    }
    return entries;
}

export function assignBillingCode(record, previous, aliases, records) {
    const entries = billingCodeRecords(aliases, records);
    if (previous) {
        const previousCode = normalizeCode(previous.code);
        if (/^[A-Z]{3}$/.test(previousCode) && entries.get(previousCode)?.id === previous.id) return previousCode;
        for (const [code, owner] of entries) {
            if (owner?.id === previous.id) return code;
        }
    }

    for (const [code, reference] of Object.entries(aliases)) {
        if (resolveBillingRecord(reference, [record]) && !entries.get(code)) return code;
    }

    const supplied = normalizeCode(record.code);
    if (/^[A-Z]{3}$/.test(supplied) && !entries.has(supplied)) return supplied;

    const name = String(record.name ?? '').normalize('NFD').toUpperCase();
    const preferred = name.replace(/[^A-Z]/g, '').padEnd(3, 'X').slice(0, 3);
    if (!entries.has(preferred)) return preferred;
    for (let index = 0; index < 26 ** 3; index++) {
        const code = alphabet[Math.floor(index / 676)] +
            alphabet[Math.floor(index / 26) % 26] + alphabet[index % 26];
        if (!entries.has(code)) return code;
    }
    throw new Error('All three-letter billing codes are in use.');
}
