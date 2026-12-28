// The Excel files Ask AI makes (services/xlsx.ts), read back with the app's own
// Excel reader, and what a sheet is made from (sheetRules.ts).
//
//   node --test frontend/tests/xlsx.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { load } from './helpers/load.mjs';

const { writeXlsx } = await load('services/xlsx.ts');
const { readXlsx } = await load('views/inventoryXlsx.ts');
const { cardOf, columnType, ownTable, parseCard, parseRecipe, pickColumns, totalsOf } = await load('sheetRules.ts');

const SALES = {
    title: 'Sales',
    columns: [{ name: 'Date', type: 'date' }, { name: 'Buyer', type: 'text' }, { name: 'Qty', type: 'number', total: true }, { name: 'Amount (₹)', type: 'money', total: true }],
    rows: [['2026-12-01', 'Asha & Sons <Pune>', 1, 120000], ['2026-12-02', '=HYPERLINK("http://bad")', 2, 50.5], [null, 'नेहा \u0007 पटेल 🎨', 1, null]],
};

test('a sheet reads back as it was written, with a total row', async () => {
    const file = await writeXlsx(SALES);
    assert.equal(file.type, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    const { table } = await readXlsx(await file.arrayBuffer());
    assert.deepEqual(table, [
        ['Date', 'Buyer', 'Qty', 'Amount (₹)'],
        ['46357', 'Asha & Sons <Pune>', '1', '120000'],
        ['46358', '=HYPERLINK("http://bad")', '2', '50.5'], // text, not a formula
        ['', 'नेहा  पटेल 🎨', '1', ''], // the control character is gone
        ['Total', '', '4', '120050.5'],
    ]);
    assert.equal(new Date(Date.UTC(1899, 11, 30) + 46357 * 86_400_000).toISOString().slice(0, 10), '2026-12-01');
});

test('a day that is not one stays as text, and many columns get their letters', async () => {
    const columns = Array.from({ length: 30 }, (_, i) => ({ name: `C${i + 1}`, type: i ? 'text' : 'date' }));
    const { table } = await readXlsx(await (await writeXlsx({ title: 'Wide', columns, rows: [columns.map((_, i) => (i ? String(i) : 'soon'))] })).arrayBuffer());
    assert.equal(table[1][0], 'soon');
    assert.equal(table[1][29], '29');
    assert.equal(table.length, 2); // nothing to add up, so no total row
});

test("a table the AI worked out gets each column's kind from what is in it", () => {
    const d = ownTable(parseRecipe({
        title: ' Prices ', columns: ['Artist', 'Phone', 'Price (₹)', 'Seen on', 'Pieces'], totals: ['pieces', 'Artist'],
        rows: [['Raza', '09800000000', '₹1,20,000', '2026-12-01', '3'], ['Husain', '9811111111', '50000.50', '', '4'], ['', '', '', '', '']],
    }));
    assert.deepEqual(d.columns.map(c => c.type), ['text', 'text', 'money', 'date', 'number']);
    assert.deepEqual(d.rows, [['Raza', '09800000000', 120000, '2026-12-01', 3], ['Husain', '9811111111', 50000.5, null, 4]]);
    assert.deepEqual(totalsOf(d), { Pieces: 7 }); // text is never added up
    assert.equal(columnType('Invoice no.', ['12', '13']), 'text');
    assert.equal(columnType('Notes', []), 'text');
    // Rows written as { column: value } work too.
    assert.deepEqual(parseRecipe({ columns: ['A', 'B'], rows: [{ B: 2, A: 'x' }] }).rows, [['x', '2']]);
});

test('columns can be chosen, and a card shows the first rows as people read them', () => {
    const some = pickColumns(SALES, ['amount', 'buyer', 'nothing like it']);
    assert.deepEqual(some.columns.map(c => c.name), ['Amount (₹)', 'Buyer']);
    assert.deepEqual(some.rows[0], [120000, 'Asha & Sons <Pune>']);
    assert.equal(pickColumns(SALES, ['zzz']), SALES);
    const card = cardOf(SALES, parseRecipe({ title: 'Sales', source: 'sales', from: '2026-12-01' }));
    assert.equal(card.count, 3);
    assert.deepEqual(card.preview[0], ['1 Dec 2026', 'Asha & Sons <Pune>', '1', '₹1,20,000']);
    assert.deepEqual(parseCard(JSON.parse(JSON.stringify(card))), card);
    // Whatever a saved chat sends, a card comes out in shape.
    assert.deepEqual(parseCard({ count: 'x', preview: 'y', recipe: 5 }), { title: 'Sheet', count: 0, columns: [], preview: [], recipe: { title: 'Sheet' } });
});
