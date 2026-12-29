// The sales ledger's shared rules (salesRules.ts): tags, per-tag totals, photo links.
//
//   node --test frontend/tests/salesRules.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { load } from './helpers/load.mjs';

const r = await load('salesRules.ts');

test('totals per tag: a sale counts under each of its tags, untagged last', () => {
    const rows = r.summarizeByTag([
        { amount: 100, tags: ['Diwali Fair'] },
        { amount: 0.1, tags: ['Diwali Fair', 'Online'] },
        { amount: 0.2, tags: ['diwali fair'] },
        { amount: 50, tags: [] },
        { amount: 500, tags: ['Online'] },
    ]);
    assert.deepEqual(rows, [
        { tag: 'Online', count: 2, amount: 500.1 },
        { tag: 'Diwali Fair', count: 3, amount: 100.3 },
        { tag: '', count: 1, amount: 50 },
    ]);
    assert.deepEqual(r.summarizeByTag([]), []);
});

test('tags are tidied before they are stored', () => {
    assert.deepEqual(r.cleanTags([' Art  Mela ', 'ART MELA', null, '', 'x'.repeat(60)]), ['Art Mela', 'x'.repeat(40)]);
    assert.deepEqual(r.cleanTags('Diwali'), [], 'not a list');
});

test('photo links must be our own uploads', () => {
    assert.equal(r.isFileUrl('/api/files/uploads/a.jpg'), true);
    assert.equal(r.isFileUrl('/api/o/org-123/files/uploads/a.jpg'), true);
    assert.equal(r.isFileUrl('https://example.com/a.jpg'), false);
    assert.equal(r.isFileUrl('/api/files/a.jpg?x=1'), false);
    assert.equal(r.isFileUrl(42), false);
});

test('several items: shared problems once, each item’s own named', () => {
    const base = { artworkId: null, itemTitle: 'Print', itemPrice: 0, qty: 1, contactId: null, buyerName: '', buyerPhone: '', saleDate: r.todayIso(), amount: 100, paymentMode: 'Cash', referenceNo: '', notes: '', tags: [], photoUrls: [] };
    assert.deepEqual(r.cartErrors([], [], []), ['Add the item sold: type it under Custom, or pick a piece under Inventory.']);
    assert.deepEqual(r.cartErrors([base, { ...base, amount: 0 }], ['Print', 'Card'], ['', 'Only 1 in stock.']), [
        'Enter the buyer’s name.',
        'Card: Enter the amount received.',
        'Card: Only 1 in stock.',
    ]);
    assert.deepEqual(r.cartErrors([{ ...base, buyerName: 'A', itemTitle: '' }], [''], ['']), ['Choose the piece sold, or type what it was.']);
});

test('items with one sale number, or one invoice, are shown as one sale', () => {
    const row = (id, saleNumber, extra = {}) => ({ id, saleNumber, invoiceId: null, itemTitle: id, qty: 1, amount: 0.1, imageUrl: null, photoUrls: [], tags: [], paymentMode: 'Cash', ...extra });
    // Newest first, as the ledger lists them, with another sale in between.
    const rows = [
        row('frame', 'SAL-002', { amount: 0.2, qty: 2, imageUrl: '/f.jpg' }), row('alone', 'SAL-003'), row('vase', 'SAL-002'),
        row('line2', 'SAL-006', { invoiceId: 'inv1' }), row('line1', 'SAL-005', { invoiceId: 'inv1' }),
    ];
    const sales = r.combineSales(rows);
    assert.deepEqual(sales.map(s => [s.saleNumber, s.itemTitle, s.amount, s.items.map(i => i.id)]), [
        ['SAL-002', 'vase, frame × 2', 0.3, ['vase', 'frame']],
        ['SAL-003', 'alone', 0.1, ['alone']],
        ['SAL-005–SAL-006', 'line1, line2', 0.2, ['line1', 'line2']],
    ]);
    assert.equal(sales[0].imageUrl, '/f.jpg');
    assert.deepEqual(r.summarize(rows.slice(0, 3)), { count: 3, totalAmount: 0.4, byMode: { Cash: { count: 2, amount: 0.4 } } });
});
