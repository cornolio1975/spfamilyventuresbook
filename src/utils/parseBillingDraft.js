import { resolveVendorCode } from './vendorCodes.js';
import { resolveBillingRecord } from './resolveBillingRecord.js';
import { hasBillableAmount } from './billingItemAmount.js';

const DATE_LINE = /^(?:date\s*:?\s*)?(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/i;
const SEPARATOR_LINE = /^[-–—]+$/;
const CUSTOMER_LINE = /^[a-z]{3}$/i;
const ITEM_LINE = /^(?:([a-z]{3})\s+)?([a-z]{3})\s+(\d+(?:\.\d+)?)\s*(kg|pcs?)\s+(?:rm\s*)?(\d+(?:\.\d{1,2})?):?$/i;
const BALANCE_LINE = /^bal(?:\s*:\s*|\s+)(?:rm\s*)?(-?\d+(?:\.\d{1,2})?)$/i;

function lookupRecord(code, aliases, records, type) {
    if (!Object.hasOwn(aliases, code)) throw new Error(`Unknown ${type} code ${code}.`);

    const record = resolveBillingRecord(aliases[code], records);
    if (!record) throw new Error(`${type} ${code} is missing from the catalog.`);
    return record;
}

const PAYMENT_START = /^[a-z]{3}\s+bal(?:[\s:]|$)/i;

export function parseBillingEntries(input, customers, products, codes) {
    const { date, blocks } = parseEntryBlocks(input, 'entry');
    return blocks.map(block => {
        const [first, second] = block;
        const paymentStart = first && (PAYMENT_START.test(first.text) ||
            (CUSTOMER_LINE.test(first.text) && BALANCE_PREFIX.test(second?.text ?? '')));
        if (!paymentStart) {
            return { type: 'bill', draft: parseBill(block, date, customers, products, codes) };
        }

        const entry = block.map(line => line.text).join(' ');
        const match = entry.match(/^([a-z]{3})\s+(bal(?:[\s:]|$).*)$/i);
        const balance = Number(match?.[2].match(BALANCE_LINE)?.[1]);
        const remainingCents = Math.round(balance * 100);
        if (!Number.isSafeInteger(remainingCents) || balance < 0) {
            throw new Error(`Line ${first.number}: Enter a customer code and remaining balance, for example HPL Bal 2500. Put any bill items before Bal.`);
        }

        const code = match[1].toUpperCase();
        const customer = lookupRecord(code, codes.customers, customers, 'Customer');
        return { type: 'payment', draft: { date, customerId: customer.id, customerName: customer.name, remainingCents } };
    });
}

const VENDOR_CODE_LINE = /^(?:[a-z]{3}|V-[^\s:,]+)$/i;
const BALANCE_PREFIX = /^bal(?:[\s:]|$)/i;
const VENDOR_ITEM_LINE = /^([a-z]{3})\s+(\d+(?:\.\d+)?)\s*(kg|pcs?)\s+(?:rm\s*)?(\d+(?:\.\d{1,2})?):?$/i;

export function getVendorHandoff(input, vendors, customers, codes) {
    const { blocks } = parseEntryBlocks(input, 'entry');
    let vendorEntries = 0;
    for (const [first] of blocks) {
        const code = first?.text.match(/^(V-[^\s:,]+|[a-z]{3})(?=$|[:,]?\s)/i)?.[1].toUpperCase();
        if (!code || !resolveVendorCode(code, vendors)) continue;
        const customer = Object.hasOwn(codes.customers, code) &&
            resolveBillingRecord(codes.customers[code], customers);
        if (customer) return 'ambiguous';
        vendorEntries++;
    }
    if (!vendorEntries) return null;
    return vendorEntries === blocks.length ? 'vendor' : 'mixed';
}

export function hasVendorBillItems(input) {
    const [, ...lines] = input.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    return lines.some((line, index) =>
        VENDOR_ITEM_LINE.test(line) ||
        (VENDOR_CODE_LINE.test(line) && lines[index + 1] &&
            !BALANCE_PREFIX.test(lines[index + 1]) && !SEPARATOR_LINE.test(lines[index + 1]))
    );
}

export function parseVendorBillDraft(input, vendors, products, codes) {
    const { date, blocks } = parseEntryBlocks(input, 'bill');
    if (blocks.length !== 1) throw new Error('Review one itemized vendor bill at a time. Submit vendor payments separately.');

    const [vendorLine, ...itemLines] = blocks[0];
    if (!VENDOR_CODE_LINE.test(vendorLine?.text ?? '')) {
        throw new Error('Put the vendor code on its own line after the date.');
    }
    const code = vendorLine.text.toUpperCase();
    const vendor = resolveVendorCode(code, vendors);
    if (!vendor) throw new Error(`Line ${vendorLine.number}: Unknown vendor code ${code}.`);

    const lastLine = itemLines.at(-1);
    const balanceMatch = lastLine?.text.match(BALANCE_LINE);
    const previousBalanceCents = balanceMatch ? Math.round(Number(balanceMatch[1]) * 100) : undefined;
    if (balanceMatch) {
        if (!Number.isSafeInteger(previousBalanceCents) || Number(balanceMatch[1]) < 0) {
            throw new Error(`Line ${lastLine.number}: Enter a valid previous balance.`);
        }
        itemLines.pop();
    }

    const items = itemLines.flatMap(line => {
        try {
            const match = line.text.match(VENDOR_ITEM_LINE);
            if (!match) throw new Error('Use item code, quantity with unit, and unit price. Example: APP 21kg 7.');
            const [, productCode, rawQuantity, rawUnit, rawPrice] = match;
            return parseItem(productCode, rawQuantity, rawUnit, rawPrice, products, codes);
        } catch (error) {
            throw new Error(`Line ${line.number}: ${error.message}`);
        }
    });

    if (!items.length) throw new Error('Include at least one item with a nonzero amount for this bill.');
    return { date, vendorId: vendor.id, items, previousBalanceCents };
}

export function parseVendorPayments(input, vendors) {
    const { date, blocks } = parseEntryBlocks(input, 'payment');
    const seen = new Set();
    return blocks.map(block => {
        const entry = block.map(line => line.text).join(' ');
        const match = entry.match(/^([a-z]{3}|V-\S+?)\s*[:,]?\s+(bal(?:[\s:]|$).*)$/i);
        const balance = match?.[2].match(BALANCE_LINE);
        const remainingCents = Math.round(Number(balance?.[1]) * 100);
        const line = block[0]?.number ?? 2;
        if (!Number.isSafeInteger(remainingCents) || Number(balance[1]) < 0) {
            throw new Error(`Line ${line}: Enter a vendor code and remaining balance, for example DEA Bal 2500.`);
        }

        const code = match[1].toUpperCase();
        const vendor = resolveVendorCode(code, vendors);
        if (!vendor) throw new Error(`Line ${line}: Unknown vendor code ${code}.`);
        if (seen.has(vendor.id)) throw new Error(`Line ${line}: Enter only one balance for ${vendor.name}.`);
        seen.add(vendor.id);
        return { date, vendorId: vendor.id, vendorName: vendor.name, remainingCents };
    });
}

export function parseBillingBatch(input, customers, products, codes) {
    const { date, blocks } = parseEntryBlocks(input, 'bill');
    return blocks.map(block => parseBill(block, date, customers, products, codes));
}

function parseEntryBlocks(input, type) {
    const lines = input.split(/\r?\n/).map((line, index) => ({
        text: line.trim(),
        number: index + 1
    })).filter(line => line.text);

    const dateMatch = lines[0]?.text.match(DATE_LINE);
    if (!dateMatch) throw new Error('Start with a date such as 21/11/26 or Date 21/11/2026.');

    const date = parseBillDate(dateMatch, lines[0].number, type);

    const blocks = [[]];
    for (const line of lines.slice(1)) {
        if (DATE_LINE.test(line.text)) {
            throw new Error(`Line ${line.number}: Remove this date. Every ${type} uses the date on the first line.`);
        }

        if (SEPARATOR_LINE.test(line.text)) {
            if (!blocks.at(-1).length) throw new Error(`Line ${line.number}: Add a ${type} before the divider.`);
            blocks.push([]);
        } else {
            blocks.at(-1).push(line);
        }
    }
    if (!blocks.at(-1).length && blocks.length > 1) {
        throw new Error(`Line ${lines.at(-1).number}: Add a ${type} after the divider.`);
    }

    return { date, blocks };
}

function parseBillDate(dateMatch, lineNumber, type = 'bill') {
    const [, day, month, rawYear] = dateMatch;
    const year = rawYear.length === 2 ? `20${rawYear}` : rawYear;
    const date = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
    const checkedDate = new Date(`${date}T00:00:00Z`);
    if (Number(year) === 0 || !Number.isFinite(checkedDate.getTime()) ||
        checkedDate.toISOString().slice(0, 10) !== date) {
        throw new Error(`Line ${lineNumber}: Enter a valid ${type} date.`);
    }
    return date;
}

export function parseBillingDraft(input, customers, products, codes) {
    const drafts = parseBillingBatch(input, customers, products, codes);
    if (drafts.length !== 1) throw new Error('Use one customer per bill.');
    return drafts[0];
}

function parseBill(itemLines, date, customers, products, codes) {
    const customerLine = CUSTOMER_LINE.test(itemLines[0]?.text ?? '') ? itemLines.shift() : null;
    let customer;
    if (customerLine) {
        try {
            customer = lookupRecord(customerLine.text.toUpperCase(), codes.customers, customers, 'Customer');
        } catch (error) {
            throw new Error(`Line ${customerLine.number}: ${error.message}`);
        }
    }

    const lastLine = itemLines.at(-1);
    const balanceMatch = lastLine?.text.match(BALANCE_LINE);
    const previousBalanceCents = balanceMatch ? Math.round(Number(balanceMatch[1]) * 100) : undefined;
    if (balanceMatch) {
        if (!Number.isSafeInteger(previousBalanceCents) || Number(balanceMatch[1]) < 0) {
            throw new Error(`Line ${lastLine.number}: Enter a valid previous balance.`);
        }
        itemLines.pop();
    }

    if (!itemLines.length) {
        const line = balanceMatch ? lastLine : customerLine;
        const message = 'Enter at least one item below the customer code.';
        throw new Error(line ? `Line ${line.number}: ${message}` : message);
    }

    const items = itemLines.flatMap(line => {
        try {
            if (/^bal(?:\s|:|$)/i.test(line.text)) throw new Error('Put one balance at the end, for example Bal 0.');
            const match = line.text.match(ITEM_LINE);
            if (!match) throw new Error('Use item code, quantity with unit, and unit price. Example: APP 14kg 8.70.');

            const [, customerCode, productCode, rawQuantity, rawUnit, rawPrice] = match;
            if (customerCode) {
                const currentCustomer = lookupRecord(customerCode.toUpperCase(), codes.customers, customers, 'Customer');
                if (customer && currentCustomer.id !== customer.id) throw new Error('Use one customer per bill.');
                customer = currentCustomer;
            }
            if (!customer || (!customerLine && !customerCode)) throw new Error('Put the customer code on its own line after the date.');

            return parseItem(productCode, rawQuantity, rawUnit, rawPrice, products, codes);
        } catch (error) {
            throw new Error(`Line ${line.number}: ${error.message}`);
        }
    });

    if (!items.length) {
        throw new Error(`Line ${itemLines[0].number}: Include at least one item with a nonzero amount for this bill.`);
    }

    return { date, customerId: customer.id, items, previousBalanceCents };
}


function parseItem(productCode, rawQuantity, rawUnit, rawPrice, products, codes) {
    const product = lookupRecord(productCode.toUpperCase(), codes.products, products, 'Item');
    const qty = Number(rawQuantity);
    const price = Number(rawPrice);
    const amount = qty * price;
    if (!Number.isFinite(amount)) throw new Error('Enter a valid quantity and unit price.');
    if (!hasBillableAmount(amount)) return [];

    return [{ productId: product.id, qty, unit: rawUnit.toLowerCase() === 'kg' ? 'Kg' : 'Pcs', price, discount: 0, memo: '' }];
}
