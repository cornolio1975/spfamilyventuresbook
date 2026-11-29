import { customerOutstandingCents } from '../utils/customerOutstanding.js';
import { formatDateShort } from '../utils/dateUtils.js';
import { billableItemsKey } from '../utils/billingItemAmount.js';

function saleKey(sale, includePreviousBalance = false) {
    const key = [sale.date, Number(sale.customerId), billableItemsKey(sale.items)];
    if (includePreviousBalance) key.push(Number(sale.prevBalance || 0));
    return JSON.stringify(key);
}

async function getOutstanding(db, { customerId, date }) {
    const customerIds = [Number(customerId), String(customerId)];
    const [sales, payments] = await Promise.all([
        db.sales.where('customerId').anyOf(customerIds).toArray(),
        db.payments.where('customerId').anyOf(customerIds).toArray()
    ]);
    if (sales.length && sales.every(sale => sale.date > date)) {
        throw new Error('Choose a date on or after the customer’s first recorded invoice to reconcile the balance.');
    }
    return {
        outstandingCents: customerOutstandingCents(sales, payments, date),
        openingBalance: sales.length ? undefined : 0
    };
}

function reconcileSale(sale, outstandingCents, previousBalanceCents) {
    if (sale.date > formatDateShort(new Date())) {
        throw new Error('A balance reconciliation cannot be dated in the future.');
    }

    const subtotalCents = Math.round(sale.subtotal * 100);
    const dueCents = previousBalanceCents + subtotalCents;
    const paymentCents = outstandingCents - previousBalanceCents;
    if (!Number.isSafeInteger(dueCents) || !Number.isSafeInteger(paymentCents) ||
        !Number.isSafeInteger(previousBalanceCents) || previousBalanceCents < 0) {
        throw new Error('Enter a valid previous balance and bill total.');
    }
    if (paymentCents < 0) {
        throw new Error(`The previous balance exceeds the customer’s recorded outstanding of RM ${(outstandingCents / 100).toFixed(2)}. Check the balance and customer history.`);
    }
    return {
        paymentCents,
        invoice: {
            ...sale,
            subtotal: subtotalCents / 100,
            prevBalance: previousBalanceCents / 100,
            grandTotal: dueCents / 100,
            paidAmount: 0
        }
    };
}

export function previewAssistantSale(db, draft) {
    return db.transaction('r', db.sales, db.payments, async () => {
        const { outstandingCents } = await getOutstanding(db, draft);
        const { paymentCents } = reconcileSale(draft, outstandingCents, draft.previousBalanceCents);
        return { outstandingCents, paymentCents };
    });
}

export function previewAssistantSales(db, sales) {
    return processAssistantSales(db, sales, false);
}

export function saveAssistantSales(db, sales) {
    return processAssistantSales(db, sales, true);
}

function processAssistantSales(db, sales, save) {
    return db.transaction(save ? 'rw' : 'r', db.sales, db.payments, async () => {
        const dates = [...new Set(sales.map(sale => sale.date))];
        const existing = dates.length ? await db.sales.where('date').anyOf(dates).toArray() : [];
        const comparableSales = existing.filter(sale => Array.isArray(sale.items));
        const seen = new Set(comparableSales.map(sale => saleKey(sale)));
        const seenWithBalance = new Set(comparableSales.map(sale => saleKey(sale, true)));
        const ids = [];
        const previews = [];
        const processedCustomers = new Set();

        for (const draft of sales) {
            const { previousBalanceCents, expectedOutstandingCents, ...sale } = draft;
            const key = saleKey(sale);
            const keyWithBalance = saleKey(sale, true);
            if (previousBalanceCents === undefined ? seenWithBalance.has(keyWithBalance) : seen.has(key)) {
                previews.push({ draft, skipReason: 'Duplicate bill' });
                continue;
            }

            let invoice = sale;
            let paymentCents = 0;
            let outstandingCents;
            if (previousBalanceCents !== undefined) {
                if (!save && processedCustomers.has(String(sale.customerId))) {
                    throw new Error('Put the bill with Bal first when entering multiple bills for one customer.');
                }
                const ledger = await getOutstanding(db, sale);
                outstandingCents = ledger.outstandingCents;
                if (expectedOutstandingCents !== undefined && outstandingCents !== expectedOutstandingCents) {
                    throw new Error('The customer balance changed. Review the Billing Assistant entry again before saving.');
                }
                ({ invoice, paymentCents } = reconcileSale(sale, outstandingCents, previousBalanceCents));
                if (ledger.openingBalance !== undefined) invoice.openingBalance = ledger.openingBalance;
            }
            previews.push({ draft, outstandingCents, paymentCents, totalCents: Math.round(invoice.grandTotal * 100) });
            if (save) {
                const id = await db.sales.add(invoice);
                if (paymentCents > 0) {
                    await db.payments.add({
                        id: `assistant-sale-payment:${id}`,
                        customerId: sale.customerId,
                        date: sale.date,
                        amount: paymentCents / 100,
                        memo: `Billing Assistant invoice #${id}`
                    });
                }
                ids.push(id);
            }
            processedCustomers.add(String(sale.customerId));
            seen.add(key);
            seenWithBalance.add(saleKey(invoice, true));
        }

        return save ? { ids, skipped: sales.length - ids.length } : previews;
    });
}
