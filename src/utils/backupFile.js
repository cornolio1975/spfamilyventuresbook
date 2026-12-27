import { formatDateShort } from './dateUtils.js';
import billingCodes from '../data/billingCodes.json';
import { assignBillingCode } from './billingCatalogCodes.js';
const collections = [
    'customers', 'products', 'sales', 'settings',
    'vendors', 'vendor_purchases', 'payments', 'vendor_payments',
];
const legacyCollections = collections.slice(0, 4);
const labels = [
    'Customers', 'Products', 'Invoices (all dates)', 'Company settings',
    'Vendors', 'Vendor bills', 'Customer payments', 'Vendor payments',
];

function describeTables(data) {
    return collections.map((name, index) =>
        `${labels[index]}: ${data[name]?.length ?? 'missing'}`).join('\n');
}

function sortKeys(value) {
    if (Array.isArray(value)) return value.map(sortKeys);
    if (value && typeof value === 'object') {
        return Object.fromEntries(Object.keys(value).sort().map(key => [key, sortKeys(value[key])]));
    }
    return value;
}

function recordsMatch(existing, incoming, hasBillingCode) {
    // Legacy backups can serialize the same record key as either a number or text.
    const comparable = { ...incoming, id: existing.id };
    if (hasBillingCode) {
        // The importer assigns codes from the destination catalog. A retry may see
        // a different code even when all of the business fields match.
        comparable.code = existing.code;
    }
    return JSON.stringify(sortKeys(existing)) === JSON.stringify(sortKeys(comparable));
}

function customerIdentityMatches(existing, incoming, hasBillingCode) {
    const withoutContactDetails = ({ contact, email, address, ...identity }) => identity;
    return typeof existing.name === 'string' && Boolean(existing.name.trim()) &&
        recordsMatch(withoutContactDetails(existing), withoutContactDetails(incoming), hasBillingCode);
}

async function checksum(data) {
    const bytes = new TextEncoder().encode(JSON.stringify(sortKeys(data)));
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function readBackup(data) {
    if (!data || ![1, 2].includes(data.version)) throw new Error('Unsupported backup format.');

    const names = data.version === 2 ? collections : legacyCollections;
    for (const name of names) {
        const rows = data[name];
        if (data.version === 1 && name === 'settings' && rows === undefined) continue;
        if (!Array.isArray(rows)) throw new Error(`Missing or invalid table: ${name}.`);
        const ids = new Set();
        for (const row of rows) {
            const id = row?.id;
            if (!row || Array.isArray(row) ||
                !(Number.isSafeInteger(id) || (typeof id === 'string' && id.trim())) ||
                (typeof id === 'string' && id.includes('/')) || ids.has(String(id))) {
                throw new Error(`Invalid or duplicate record ID in ${name}.`);
            }
            ids.add(String(id));
        }
    }

    if (data.version === 2 && data.sha256 !== undefined) {
        const { sha256, ...payload } = data;
        if (await checksum(payload) !== sha256) throw new Error('Backup checksum does not match.');
    }
    return names.filter(name => data[name] !== undefined);
}

export async function exportBackup(db, saveFile, filename) {
    try {
        const tables = collections.map(name => db.table(name));
        const { rows, invoiceCount } = await db.transaction('r', tables, async () => {
            const rows = await Promise.all(tables.map(table => table.toArray()));
            const invoiceCount = await db.table('sales').count();
            return { rows, invoiceCount };
        });
        const exportedAt = new Date();
        const data = JSON.parse(JSON.stringify({
            version: 2,
            timestamp: exportedAt.toISOString(),
            ...Object.fromEntries(collections.map((name, index) => [name, rows[index]])),
        }));
        data.sha256 = await checksum(data);
        const file = JSON.stringify(data, null, 2);
        const savedData = JSON.parse(file);
        await readBackup(savedData);
        if (savedData.sales.length !== invoiceCount) {
            return {
                success: false,
                message: `Backup stopped. The file contains ${savedData.sales.length} invoices and the database contains ${invoiceCount}. Try exporting again.`,
            };
        }
        const today = formatDateShort(exportedAt);
        const todayCount = savedData.sales.filter(sale => sale.date === today).length;
        const exportTime = exportedAt.toISOString().slice(11, 23).replace(/[:.]/g, '');
        const uniqueFilename = filename.replace(/\.json$/i, `_${exportTime}Z.json`);
        await saveFile(new Blob([file], { type: 'application/json' }), uniqueFilename);

        return {
            success: true,
            message: `Verified backup generated.\n\n${describeTables(savedData)}\nInvoices dated ${today}: ${todayCount}\n\nCheck that the file is saved before importing it on another device.`,
        };
    } catch (error) {
        console.error('Export failed:', error);
        return { success: false, message: 'Failed to export and verify the backup.' };
    }
}

async function planImport(db, data, names) {
    const additions = [];
    const invoiceUpdates = [];
    const billUpdates = [];
    const duplicateBills = [];
    const conflicts = [];
    const blocked = [];
    const blockedCustomers = new Set();
    const blockedProducts = new Set();
    const blockedVendors = new Set();
    const blockedVendorLedgers = new Set();
    let matched = 0;
    let keptSettings = 0;

    for (const name of names) {
        const current = await db.table(name).toArray();
        const byId = new Map(current.map(row => [row.id, row]));
        const aliases = Object.hasOwn(billingCodes, name) ? billingCodes[name] : null;
        const verifiedBills = name === 'vendor_purchases' && data.version === 2 && Boolean(data.sha256);
        const backupBillIds = verifiedBills ? new Set(data[name].map(row => String(row.id))) : null;
        const localOnlyBills = verifiedBills ? current.filter(row => !backupBillIds.has(String(row.id))) : [];
        for (const row of data[name]) {
            const alternate = typeof row.id === 'number' ? String(row.id) : Number(row.id);
            const existing = byId.get(row.id) ??
                (String(alternate) === String(row.id) ? byId.get(alternate) : undefined);
            const customerBlocked = (name === 'sales' || name === 'payments') &&
                blockedCustomers.has(String(row.customerId));
            const productBlocked = name === 'sales' && Array.isArray(row.items) &&
                row.items.some(item => blockedProducts.has(String(item?.productId)));
            if (verifiedBills && !blockedVendors.has(String(row.vendorId))) {
                // Only reconcile an unambiguous reissued bill with identical business fields.
                const copies = localOnlyBills.filter(bill => recordsMatch(bill, row, false));
                if (copies.length === 1 && data[name].filter(bill => recordsMatch(bill, row, false)).length === 1 &&
                    (existing === undefined || recordsMatch(existing, row, false))) {
                    duplicateBills.push(copies[0].id);
                }
            }
            if (existing !== undefined) {
                if (recordsMatch(existing, row, aliases !== null)) {
                    matched++;
                } else if (name === 'sales' && data.version === 2 && data.sha256 &&
                    existing.customerId != null && String(existing.customerId) === String(row.customerId) &&
                    !customerBlocked && !productBlocked) {
                    invoiceUpdates.push({ existing, incoming: { ...row, id: existing.id } });
                } else if (verifiedBills && row.vendorId != null &&
                    String(existing.vendorId) === String(row.vendorId) && existing.date === row.date &&
                    !blockedVendors.has(String(row.vendorId))) {
                    billUpdates.push({ existing, incoming: { ...row, id: existing.id } });
                } else if (name === 'settings') {
                    keptSettings++;
                } else {
                    conflicts.push(`${name} #${row.id}`);
                    if (name === 'customers' && !customerIdentityMatches(existing, row, aliases !== null)) {
                        blockedCustomers.add(String(row.id));
                    }
                    if (name === 'products') blockedProducts.add(String(row.id));
                    if (name === 'vendors') blockedVendors.add(String(row.id));
                    if (name === 'vendor_purchases') {
                        blockedVendorLedgers.add(String(row.vendorId));
                        blockedVendorLedgers.add(String(existing.vendorId));
                    }
                }
                continue;
            }
            const vendorBlocked = (name === 'vendor_purchases' || name === 'vendor_payments') &&
                blockedVendors.has(String(row.vendorId));
            const allocationBlocked = name === 'vendor_payments' &&
                blockedVendorLedgers.has(String(row.vendorId));
            if (customerBlocked || productBlocked || vendorBlocked || allocationBlocked) {
                blocked.push(`${name} #${row.id}`);
                continue;
            }
            const entry = aliases ? { ...row, code: assignBillingCode(row, null, aliases, current) } : row;
            additions.push({ name, entry });
            if (aliases) current.push(entry);
        }
    }
    return { additions, invoiceUpdates, billUpdates, duplicateBills, conflicts, blocked, matched, keptSettings };
}

function describeConflicts(records) {
    return records.slice(0, 5).join(', ') + (records.length > 5 ? ', …' : '');
}

export async function importBackup(db, file, confirmImport) {
    try {
        const contents = await file.text();
        const data = JSON.parse(contents.replace(/^\uFEFF/, ''));
        const names = await readBackup(data);
        const tables = names.map(name => db.table(name));
        const preview = await db.transaction('r', tables, () => planImport(db, data, names));
        const { additions, invoiceUpdates, billUpdates, duplicateBills, conflicts, blocked, matched, keptSettings } = preview;
        let applyInvoiceUpdates = false;
        if (invoiceUpdates.length) {
            const examples = invoiceUpdates.slice(0, 5).map(({ existing, incoming }) =>
                `#${existing.id}: ${existing.date} / RM ${existing.subtotal ?? existing.grandTotal} → ${incoming.date} / RM ${incoming.subtotal ?? incoming.grandTotal}`).join('\n');
            const remaining = invoiceUpdates.length > 5 ? `\nAnd ${invoiceUpdates.length - 5} more.` : '';
            applyInvoiceUpdates = confirmImport(
                `Apply backup versions to ${invoiceUpdates.length} existing invoices?\n\n${examples}${remaining}\n\nThe selected backup may contain older values. Tap Cancel to keep your local versions and continue previewing new records.`
            );
        }
        const applyBillChanges = (billUpdates.length > 0 || duplicateBills.length > 0) && confirmImport(
            `Apply ${billUpdates.length} vendor bill corrections and remove ${duplicateBills.length} older duplicate bills?\n\n` +
            `Corrected bills: ${describeConflicts(billUpdates.map(({ existing }) => '#' + existing.id)) || 'None'}.\n` +
            `Older copies: ${describeConflicts(duplicateBills.map(id => '#' + id)) || 'None'}.`
        );
        if ((billUpdates.length || duplicateBills.length) && !applyBillChanges) {
            return { success: false, message: 'Import cancelled. No records were changed.' };
        }
        const updateCount = applyInvoiceUpdates ? invoiceUpdates.length : 0;
        const details = [
            invoiceUpdates.length && !applyInvoiceUpdates ? `Keep ${invoiceUpdates.length} local invoice versions.` : '',
            data.version === 1 ? 'This is a partial backup.' : '',
            conflicts.length ? `Keep ${conflicts.length} differing local records: ${describeConflicts(conflicts)}.` : '',
            blocked.length ? `Leave out ${blocked.length} linked backup records: ${describeConflicts(blocked)}.` : '',
            applyBillChanges ? `Correct ${billUpdates.length} vendor bills and remove ${duplicateBills.length} older copies.` : '',
            keptSettings ? 'Keep existing company settings.' : '',
        ].filter(Boolean).join('\n');
        if (!confirmImport(`Import ${additions.length} new records and update ${updateCount} existing invoices?\n\n${matched} already matched.${details ? `\n${details}` : ''}`)) {
            return { success: false, message: 'Import cancelled.' };
        }

        await db.transaction('rw', tables, async () => {
            const latest = await planImport(db, data, names);
            if (JSON.stringify(latest) !== JSON.stringify(preview)) {
                throw new Error('Data changed after the preview. Select the backup again.');
            }
            for (const { name, entry } of latest.additions) {
                await db.table(name).add(entry);
            }
            if (applyBillChanges) {
                for (const { incoming } of latest.billUpdates) {
                    await db.table('vendor_purchases').put(incoming);
                }
                for (const id of latest.duplicateBills) {
                    await db.table('vendor_purchases').delete(id);
                }
            }
            if (applyInvoiceUpdates) {
                for (const { incoming } of latest.invoiceUpdates) {
                    await db.table('sales').put(incoming);
                }
            }
        });
        return {
            success: true,
            message: `Imported ${additions.length} new records and updated ${updateCount} invoices. ${matched} already matched.${details ? `\n\n${details}` : ''}`,
        };
    } catch (error) {
        console.error('Import failed:', error);
        return { success: false, message: `Import stopped. No records were changed. ${error.message}` };
    }
}
