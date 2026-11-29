import { previewAssistantPayments, saveAssistantPayments } from './assistantPayments.js';
import { previewAssistantSales, saveAssistantSales } from './saveAssistantSales.js';

export function reviewBillingEntries(db, entries, prepareSale) {
    const bills = entries.filter(entry => entry.type === 'bill').map(entry => prepareSale(entry.draft));
    const payments = entries.filter(entry => entry.type === 'payment').map(entry => entry.draft);
    const billCustomers = new Set(bills.map(bill => String(bill.customerId)));
    const paymentCustomers = new Set();
    for (const payment of payments) {
        const customerId = String(payment.customerId);
        if (billCustomers.has(customerId)) {
            throw new Error(`Put Bal after the bill items for ${payment.customerName} to review that customer's bill and payment together.`);
        }
        if (paymentCustomers.has(customerId)) {
            throw new Error(`Enter one remaining balance for ${payment.customerName}.`);
        }
        paymentCustomers.add(customerId);
    }
    return db.transaction('r', db.customers, db.sales, db.payments, async () => {
        const billPreviews = await previewAssistantSales(db, bills);
        const paymentPreviews = await previewAssistantPayments(db, payments);
        return { billPreviews, paymentPreviews };
    });
}

export function saveBillingEntries(db, { billPreviews, paymentPreviews }) {
    return db.transaction('rw', db.customers, db.sales, db.payments, async () => {
        const bills = billPreviews.map(({ draft, outstandingCents }) => ({
            ...draft, expectedOutstandingCents: outstandingCents
        }));
        const current = await previewAssistantSales(db, bills);
        if (current.some((bill, index) => bill.skipReason !== billPreviews[index].skipReason)) {
            throw new Error('The bill history changed. Review the entries again before saving.');
        }
        const { ids } = await saveAssistantSales(db, bills);
        const paymentsToSave = paymentPreviews.filter(payment => !payment.skipReason);
        if (paymentsToSave.length) await saveAssistantPayments(db, paymentsToSave);
        return { billsSaved: ids.length, paymentsSaved: paymentsToSave.length + current.filter(bill => bill.paymentCents > 0).length };
    });
}
