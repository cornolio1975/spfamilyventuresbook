import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import InvoiceView from '../components/InvoiceView';
import InvoiceFitDialog from '../components/InvoiceFitDialog';
import { db, useLiveQuery, useSettings } from '../db/hooks';
import { formatDateShort } from '../utils/dateUtils';
import { getInvoiceAmounts, getInvoiceNumber, getWhatsAppNumber } from '../utils/invoiceSharing';

const selectClass = 'w-full rounded-md border border-gray-300 bg-white p-2 text-base';
const actionClass = 'inline-flex items-center rounded-lg border px-4 py-2 text-sm font-semibold';

function InvoiceDelivery({ sale, customer, products, settings }) {
    const invoiceRef = useRef(null);
    const mounted = useRef(false);
    const [isFitOpen, setIsFitOpen] = useState(false);
    const [imageUrl, setImageUrl] = useState('');
    const [isCapturing, setIsCapturing] = useState(false);
    const [error, setError] = useState('');

    useEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; };
    }, []);

    useEffect(() => {
        if (imageUrl) return () => URL.revokeObjectURL(imageUrl);
    }, [imageUrl]);

    const invoiceNumber = `INV-${getInvoiceNumber(sale.id, settings.invoiceStart)}`;
    const { subtotal, prevBalance, paidAmount, grandTotal, balanceDue } = getInvoiceAmounts(sale);
    const phone = getWhatsAppNumber(customer.contact);
    const chatUrl = phone ? `https://web.whatsapp.com/send?phone=${phone}` : null;
    const message = [
        `Hello ${customer.name}, here is the summary for invoice ${invoiceNumber} dated ${sale.date}.`,
        `Grand total: RM ${grandTotal.toFixed(2)}`,
        `Amount paid: RM ${paidAmount.toFixed(2)}`,
        `Balance due: RM ${balanceDue.toFixed(2)}`,
        'Thank you.'
    ].join('\n');

    const prepareImage = useCallback(async () => {
        const invoice = invoiceRef.current;
        setIsCapturing(true);
        setError('');
        try {
            const { default: html2canvas } = await import('html2canvas-pro');
            if (document.fonts) await document.fonts.ready;
            await Promise.all([...invoice.querySelectorAll('img')].map(img => img.decode()));
            if (!mounted.current) return;
            const canvas = await html2canvas(invoice, { backgroundColor: '#ffffff', scale: 2 });
            const png = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
            if (!png) throw new Error('Canvas encoding failed');
            if (mounted.current) setImageUrl(URL.createObjectURL(png));
        } catch {
            if (mounted.current) setError('Could not create the invoice image. Try again.');
        } finally {
            if (mounted.current) setIsCapturing(false);
        }
    }, []);

    useEffect(() => {
        let cancelled = false;
        queueMicrotask(() => {
            if (!cancelled) void prepareImage();
        });
        return () => { cancelled = true; };
    }, [prepareImage]);

    const invoice = (
        <InvoiceView settings={settings} customer={customer} saleDate={sale.date} id={sale.id}
            items={sale.items ?? []} products={products} prevBalance={prevBalance}
            prevBalanceMemo={sale.memo} subtotal={subtotal} paidAmount={paidAmount} grandTotal={grandTotal} />
    );

    return (
        <section className="space-y-4">
            <div className="rounded-lg border bg-white p-4">
                <h2 className="font-semibold">{invoiceNumber} · {customer.name}</h2>
                {chatUrl ? (
                    <>
                        <p className="mt-1 text-sm text-gray-700">WhatsApp +{phone} · Balance due RM {balanceDue.toFixed(2)}</p>
                        <p className="mt-2 text-sm text-gray-600">Download the invoice image and attach it in the customer’s WhatsApp chat. You can also open a prefilled balance message.</p>
                    </>
                ) : (
                    <p role="status" className="mt-1 text-sm text-red-700">Add a valid WhatsApp number under Customers for {customer.name}.</p>
                )}
                <div className="mt-3 flex flex-wrap gap-2">
                    <button type="button" onClick={() => setIsFitOpen(true)} className={`${actionClass} border-gray-300 text-gray-800`}>
                        Fit Full Invoice
                    </button>
                    {imageUrl ? (
                        <a href={imageUrl} download={`${invoiceNumber}.png`} className={`${actionClass} border-blue-700 text-blue-800`}>Download Invoice Image</a>
                    ) : (
                        <button type="button" onClick={prepareImage} disabled={isCapturing} className={`${actionClass} border-blue-700 text-blue-800 disabled:opacity-50`}>
                            {isCapturing ? 'Creating Image…' : 'Create Invoice Image'}
                        </button>
                    )}
                    {chatUrl && (
                        <>
                            <a href={chatUrl} target="_blank" rel="noopener noreferrer" className={`${actionClass} border-green-700 text-green-800`}>Open WhatsApp Web</a>
                            <a href={`${chatUrl}&text=${encodeURIComponent(message)}`} target="_blank" rel="noopener noreferrer"
                                className={`${actionClass} border-green-700 bg-green-700 text-white`}>Open Balance Message</a>
                        </>
                    )}
                </div>
                {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
            </div>
            {isFitOpen && (
                <InvoiceFitDialog onClose={() => setIsFitOpen(false)}>{invoice}</InvoiceFitDialog>
            )}
            <div className="overflow-hidden rounded-lg border bg-white">
                <div ref={invoiceRef}>
                    {invoice}
                </div>
            </div>
        </section>
    );
}

export default function SendInvoices() {
    const [date, setDate] = useState(() => formatDateShort(new Date()));
    const [selectedIds, setSelectedIds] = useState([]);
    const [batch, setBatch] = useState([]);
    const [batchIndex, setBatchIndex] = useState(0);
    const customers = useLiveQuery(() => db.customers.toArray());
    const products = useLiveQuery(() => db.products.toArray());
    const settings = useSettings();
    const results = useLiveQuery(async () => ({
        date,
        invoices: date ? await db.sales.where('date').equals(date).toArray() : []
    }), [date]);

    const invoices = results?.date === date ? results.invoices : undefined;
    const customersById = new Map(customers?.map(customer => [String(customer.id), customer]));
    const groups = new Map();
    for (const sale of invoices ?? []) {
        const key = String(sale.customerId);
        const customer = customersById.get(key);
        if (!groups.has(key)) groups.set(key, { customer, sales: [] });
        groups.get(key).sales.push(sale);
    }
    const customerGroups = [...groups.entries()].sort(([, a], [, b]) =>
        (a.customer?.name ?? '').localeCompare(b.customer?.name ?? ''));
    const eligibleBills = customerGroups.flatMap(([, { customer, sales }]) =>
        getWhatsAppNumber(customer?.contact) ? sales.map(sale => ({ sale, customer })) : []);
    const selectedBills = eligibleBills.filter(({ sale }) => selectedIds.includes(sale.id));
    const allSelected = eligibleBills.length > 0 && selectedBills.length === eligibleBills.length;
    const currentBill = batch[batchIndex];

    function toggleBill(id, checked) {
        setSelectedIds(previous => checked ? [...previous, id] : previous.filter(entry => entry !== id));
    }

    return (
        <main className="mx-auto max-w-5xl space-y-4 p-4 pb-24">
            <Link to="/sales" className="inline-flex items-center gap-2 text-sm font-medium text-blue-800"><ArrowLeft size={16} /> Sales</Link>
            <h1 className="text-2xl font-bold text-gray-900">Send Bills</h1>
            <div className="space-y-4 rounded-lg border bg-white p-4">
                <label className="block max-w-xs text-sm font-medium">
                    Bill date
                    <input type="date" value={date} className={selectClass} onChange={event => {
                        setDate(event.target.value);
                        setSelectedIds([]);
                        setBatch([]);
                        setBatchIndex(0);
                    }} />
                </label>
                {date && (!invoices || !customers) && <p role="status">Loading bills…</p>}
                {date && invoices && customers && !customerGroups.length && <p role="status">No bills for this date.</p>}
                {customers && customerGroups.length > 0 && (
                    <>
                        <label className="flex items-center gap-2 font-semibold">
                            <input type="checkbox" checked={allSelected} disabled={!eligibleBills.length}
                                onChange={event => setSelectedIds(event.target.checked ? eligibleBills.map(({ sale }) => sale.id) : [])} />
                            Select all bills with WhatsApp numbers
                        </label>
                        <ul className="divide-y rounded-lg border">
                            {customerGroups.map(([key, { customer, sales }]) => {
                                const phone = getWhatsAppNumber(customer?.contact);
                                return (
                                    <li key={key} className="space-y-2 p-3">
                                        <h2 className="font-semibold">{customer?.name ?? 'Customer record missing'}</h2>
                                        <p className="text-sm text-gray-600">{phone ? `WhatsApp +${phone}` : 'A valid WhatsApp number is needed to include these bills.'}</p>
                                        {sales.map(sale => (
                                            <label key={sale.id} className="flex items-center gap-2 text-sm">
                                                <input type="checkbox" checked={Boolean(phone) && selectedIds.includes(sale.id)}
                                                    disabled={!phone} onChange={event => toggleBill(sale.id, event.target.checked)} />
                                                INV-{getInvoiceNumber(sale.id, settings.invoiceStart)} · RM {getInvoiceAmounts(sale).balanceDue.toFixed(2)} due
                                            </label>
                                        ))}
                                    </li>
                                );
                            })}
                        </ul>
                        <button type="button" disabled={!selectedBills.length || !products}
                            onClick={() => { setBatch(selectedBills); setBatchIndex(0); }}
                            className={`${actionClass} border-blue-700 bg-blue-700 text-white disabled:opacity-50`}>
                            Prepare selected bills ({selectedBills.length})
                        </button>
                    </>
                )}
            </div>
            {currentBill && products && (
                <>
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-white p-3">
                        <p role="status">Bill {batchIndex + 1} of {batch.length}</p>
                        <div className="flex gap-2">
                            <button type="button" disabled={batchIndex === 0} onClick={() => setBatchIndex(batchIndex - 1)}
                                className={`${actionClass} disabled:opacity-50`}>Previous bill</button>
                            <button type="button" disabled={batchIndex === batch.length - 1} onClick={() => setBatchIndex(batchIndex + 1)}
                                className={`${actionClass} disabled:opacity-50`}>Next bill</button>
                        </div>
                    </div>
                    <InvoiceDelivery key={currentBill.sale.id} sale={currentBill.sale} customer={currentBill.customer}
                        products={products} settings={settings} />
                </>
            )}
        </main>
    );
}
