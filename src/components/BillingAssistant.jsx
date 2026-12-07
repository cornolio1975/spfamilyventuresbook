import { Link, useNavigate } from 'react-router-dom';
import { useState } from 'react';
import { Sparkles } from 'lucide-react';
import billingCodes from '../data/billingCodes.json';
import { getVendorHandoff, parseBillingEntries } from '../utils/parseBillingDraft';
import { db } from '../db/db';
import { reviewBillingEntries, saveBillingEntries } from '../db/billingAssistantReview';

const formatCents = (cents) => `RM ${(cents / 100).toFixed(2)}`;

export default function BillingAssistant({ customers, products, vendors, open, isSaving, onApply, prepareSale }) {
    const navigate = useNavigate();
    const [input, setInput] = useState('');
    const [error, setError] = useState('');
    const [message, setMessage] = useState('');
    const [customerOnly, setCustomerOnly] = useState(false);
    const [review, setReview] = useState(null);
    const [paymentBusy, setPaymentBusy] = useState(false);
    const busy = isSaving || paymentBusy;
    const ready = Boolean(customers && products && vendors);
    const canConfirm = review && (
        review.billPreviews.some(bill => !bill.skipReason) ||
        review.paymentPreviews.some(payment => !payment.skipReason)
    );

    const prepareBills = async (event) => {
        event.preventDefault();
        if (!ready || busy) return;
        setError('');
        setMessage('');
        setPaymentBusy(true);
        try {
            if (review) {
                if (!canConfirm) return;
                const { billsSaved, paymentsSaved } = await saveBillingEntries(db, review);
                const skipped = review.billPreviews.length + review.paymentPreviews.length -
                    billsSaved - review.paymentPreviews.filter(payment => !payment.skipReason).length;
                setMessage(`Bills saved: ${billsSaved}. Payments recorded: ${paymentsSaved}.${skipped ? ` Entries skipped: ${skipped}.` : ''}`);
                setInput('');
                setCustomerOnly(false);
                setReview(null);
                return;
            }

            const handoff = !customerOnly && getVendorHandoff(input, vendors, customers, billingCodes);
            if (handoff === 'vendor') {
                navigate('/vendor-bills?assistant=1', { state: { vendorPaymentInput: input } });
                return;
            }
            if (handoff === 'ambiguous') {
                throw new Error('A code matches both a customer and a vendor. Use Bill Assistant for vendor entries or specify that this batch is for customers.');
            }
            if (handoff === 'mixed') {
                throw new Error('Enter customer and vendor batches separately. Keep the date on the first line of each batch.');
            }
            const entries = parseBillingEntries(input, customers, products, billingCodes);
            if (entries.length === 1 && entries[0].type === 'bill') {
                await onApply(entries[0].draft);
                setMessage('Review the invoice and any calculated payment below, then select Save.');
                return;
            }

            setReview(await reviewBillingEntries(db, entries, prepareSale));
        } catch (draftError) {
            setReview(null);
            setError(draftError.message);
        } finally {
            setPaymentBusy(false);
        }
    };

    return (
        <details open={open || undefined} className="rounded-lg border border-blue-200 bg-white p-4 shadow-sm">
            <summary className="cursor-pointer font-semibold text-blue-800">
                <Sparkles aria-hidden="true" size={18} className="mr-2 inline-block align-text-bottom" />
                Billing Assistant
            </summary>
            <form onSubmit={prepareBills} className="mt-4 space-y-3">
                <label htmlFor="billing-shorthand" className="block text-sm font-medium text-gray-700">
                    Bill or payment shorthand
                </label>
                <p id="billing-format" className="text-sm text-gray-600">
                    Vendor codes open Bill Assistant for review. Enter the date once. For a bill and payment together, enter the customer code, bill items, then Bal with the remaining balance before adding the new bill. For a payment only, use HPL Bal 2500. Put --- between entries.
                </p>
                <textarea
                    id="billing-shorthand"
                    aria-describedby="billing-format"
                    rows={9}
                    disabled={busy}
                    value={input}
                    onChange={(event) => {
                        setInput(event.target.value);
                        setCustomerOnly(false);
                        setReview(null);
                        setError('');
                        setMessage('');
                    }}
                    placeholder={'01/01/26\nHPL\nAPH 2kg 8.00\nBal 0\n---\nSHB Bal 1200'}
                    className="w-full rounded-md border border-gray-300 p-3 font-mono text-sm"
                />
                {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
                {error.startsWith('A code matches both') && (
                    <button type="button" className="block text-sm font-medium text-blue-800 underline"
                        onClick={() => {
                            setCustomerOnly(true);
                            setError('');
                        }}>
                        Treat this batch as customer entries
                    </button>
                )}
                <Link to="/vendor-bills?assistant=1" state={{ vendorPaymentInput: input }} className="inline-block text-sm font-medium text-blue-800 underline">
                    Open Bill Assistant for vendor bills or payments
                </Link>
                {message && <p role="status" className="text-sm text-green-700">{message}</p>}
                {review && (
                    <div className="space-y-3 rounded-md border border-blue-200 bg-blue-50 p-3 text-sm" role="status">
                        <p className="font-medium">
                            Review for {(review.billPreviews[0] ?? review.paymentPreviews[0]).draft.date.split('-').reverse().join('/')}
                        </p>
                        {review.billPreviews.map(({ draft, skipReason, totalCents, paymentCents, outstandingCents }, index) => (
                            <div key={index} className="border-b border-blue-200 pb-2">
                                <p className="font-medium">{customers.find(customer => customer.id === draft.customerId)?.name} · Bill</p>
                                {skipReason ? <p>{skipReason}</p> : (<>
                                    <ul className="mt-1 text-gray-700">
                                        {draft.items.map((item, itemIndex) => (
                                            <li key={itemIndex}>
                                                {products.find(product => product.id === item.productId)?.name} · {item.qty} {item.unit} × {formatCents(Math.round(item.price * 100))}
                                            </li>
                                        ))}
                                    </ul>
                                    <dl className="mt-1 grid grid-cols-2 gap-1">
                                        <dt>New bill subtotal</dt>
                                        <dd>{formatCents(Math.round(draft.subtotal * 100))}</dd>
                                        {draft.previousBalanceCents !== undefined && <>
                                            <dt>Outstanding before this bill</dt>
                                            <dd>{formatCents(outstandingCents)}</dd>
                                            <dt>Payment received</dt>
                                            <dd>{formatCents(paymentCents)}</dd>
                                            <dt>Balance after payment</dt>
                                            <dd>{formatCents(draft.previousBalanceCents)}</dd>
                                        </>}
                                        <dt>Total due with new bill</dt>
                                        <dd className="font-bold">{formatCents(totalCents)}</dd>
                                    </dl>
                                </>)}
                            </div>
                        ))}
                        {review.paymentPreviews.map(payment => (
                            <div key={payment.draft.customerId} className="border-t border-blue-200 pt-2">
                                <p className="font-medium">{payment.draft.customerName} · Payment</p>
                                {payment.skipReason ? (
                                    <p>{payment.skipReason}</p>
                                ) : (
                                    <dl className="mt-1 grid grid-cols-2 gap-1">
                                        <dt>Outstanding on that date</dt>
                                        <dd>{formatCents(payment.outstandingCents)}</dd>
                                        <dt>Payment received</dt>
                                        <dd className="font-bold">{formatCents(payment.amountCents)}</dd>
                                        <dt>Remaining on that date</dt>
                                        <dd>{formatCents(payment.draft.remainingCents)}</dd>
                                    </dl>
                                )}
                            </div>
                        ))}
                        {!canConfirm && <p>No new entries to record.</p>}
                    </div>
                )}
                {(!review || canConfirm) && <button
                    type="submit"
                    disabled={!ready || busy || !input.trim()}
                    className="rounded-lg bg-blue-700 px-4 py-2 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-50"
                >
                    {review ? 'Confirm entries' : 'Review entries'}
                </button>}
                {!ready && <p role="status" className="text-sm text-gray-600">Loading customers, vendors and products…</p>}
            </form>
        </details>
    );
}
