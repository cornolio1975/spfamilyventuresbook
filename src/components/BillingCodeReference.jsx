import { useRef, useState } from 'react';
import { Package, Store, Users } from 'lucide-react';
import { db, useLiveQuery } from '../db/hooks';
import { vendorCodeRows } from '../utils/vendorCodes.js';
import billingCodes from '../data/billingCodes.json';
import { billingCodeRecords } from '../utils/billingCatalogCodes.js';

const catalogs = [
    { key: 'customers', label: 'Customer Codes', column: 'Customer', icon: Users },
    { key: 'vendors', label: 'Vendor Codes', column: 'Vendor', icon: Store },
    { key: 'products', label: 'Item Codes', column: 'Item', icon: Package },
];

function CustomerPhoneEditor({ customer }) {
    const savedPhone = customer.contact ?? '';
    const [draft, setDraft] = useState(null);
    const [saving, setSaving] = useState(false);
    const [status, setStatus] = useState('');
    const phone = draft ?? savedPhone;
    const canSave = !saving && phone.trim() !== savedPhone;

    async function savePhone(event) {
        event.preventDefault();
        if (!canSave) return;

        setSaving(true);
        setStatus('');
        try {
            const updated = await db.customers.update(customer.id, { contact: phone.trim() });
            if (!updated) throw new Error('Customer no longer exists.');
            setDraft(null);
            setStatus('Saved');
        } catch {
            setStatus('Could not save phone number.');
        } finally {
            setSaving(false);
        }
    }

    return (
        <form onSubmit={savePhone} className="min-w-32">
            <div className="flex flex-wrap items-center gap-1">
                <input
                    aria-label={`Phone number for ${customer.name}`}
                    type="tel"
                    autoComplete="off"
                    value={phone}
                    disabled={saving}
                    onChange={(event) => {
                        setDraft(event.target.value);
                        setStatus('');
                    }}
                    className="w-32 rounded-md border border-gray-300 px-2 py-1 text-base"
                />
                <button
                    type="submit"
                    disabled={!canSave}
                    className="rounded-md bg-blue-700 px-2 py-1 font-medium text-white disabled:bg-gray-200 disabled:text-gray-600"
                >
                    {saving ? 'Saving…' : 'Save'}
                </button>
            </div>
            {status && <span role="status" className="mt-1 block text-xs">{status}</span>}
        </form>
    );
}

function CodeList({ catalog }) {
    const [search, setSearch] = useState('');
    const records = useLiveQuery(() => db[catalog.key].toArray(), [catalog.key]);

    const showPhone = catalog.key === 'customers';
    const catalogRows = catalog.key === 'vendors'
        ? vendorCodeRows(records ?? []).map(({ code, vendor }) => ({
            code,
            name: vendor.name,
        }))
        : Array.from(billingCodeRecords(billingCodes[catalog.key], records ?? []),
            ([code, record]) => ({ code, name: record?.name, record }));
    const query = search.trim().toLowerCase();
    const rows = catalogRows
        .filter(({ code, name }) => name && `${code} ${name}`.toLowerCase().includes(query))
        .sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true }));

    return (
        <>
            <label className="mb-3 block">
                <span className="mb-1 block text-sm font-medium text-gray-700">Search by code or name</span>
                <input
                    type="search"
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    className="w-full rounded-md border border-gray-300 px-3 py-2 text-base"
                />
            </label>
            {records && rows.length > 0 ? (
                <div className="max-h-[50vh] overflow-auto">
                    <table className="w-full text-left text-sm">
                        <thead className="sticky top-0 bg-gray-100 text-gray-700">
                            <tr>
                                <th scope="col" className="px-3 py-2">Code</th>
                                <th scope="col" className="px-3 py-2">{catalog.column}</th>
                                {showPhone && <th scope="col" className="px-3 py-2">Phone number</th>}
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100">
                            {rows.map(({ code, name, record }) => (
                                <tr key={code}>
                                    <td className="px-3 py-2 font-mono font-semibold text-blue-800">{code}</td>
                                    <td className="px-3 py-2 text-gray-800">{name}</td>
                                    {showPhone && (
                                        <td className="px-3 py-2">
                                            <CustomerPhoneEditor key={record.id} customer={record} />
                                        </td>
                                    )}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            ) : (
                <p role="status" className="py-2 text-sm text-gray-600">
                    {records ? 'No matching codes.' : 'Loading codes…'}
                </p>
            )}
        </>
    );
}

export default function BillingCodeReference() {
    const dialog = useRef(null);
    const [catalog, setCatalog] = useState(null);

    return (
        <header className="no-print flex shrink-0 flex-nowrap justify-end gap-1 border-b border-gray-200 bg-white px-2 py-1 sm:gap-2 sm:px-4">
            {catalogs.map((entry) => {
                const Icon = entry.icon;
                return (
                    <button
                        key={entry.key}
                        type="button"
                        aria-haspopup="dialog"
                        onClick={() => {
                            setCatalog(entry);
                            dialog.current.showModal();
                        }}
                        className="inline-flex min-h-8 items-center gap-1 whitespace-nowrap rounded-md border border-blue-200 bg-blue-50 px-2 text-xs font-semibold text-blue-800 hover:bg-blue-100"
                    >
                        <Icon aria-hidden="true" size={14} className="hidden sm:block" />
                        {entry.label}
                    </button>
                );
            })}
            <dialog
                ref={dialog}
                aria-labelledby="billing-code-title"
                onClose={() => setCatalog(null)}
                className="m-auto w-[calc(100%-2rem)] max-w-lg rounded-xl border-0 bg-white p-4 shadow-xl backdrop:bg-gray-900/50 sm:p-6"
            >
                <div className="mb-3 flex items-center justify-between gap-4">
                    <h2 id="billing-code-title" className="text-lg font-semibold text-gray-900">{catalog?.label}</h2>
                    <form method="dialog">
                        <button className="rounded-md px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-100">
                            Close
                        </button>
                    </form>
                </div>
                {catalog && <CodeList key={catalog.key} catalog={catalog} />}
            </dialog>
        </header>
    );
}
