// App-wide search finds records by any word, phone digits without spaces, and only where the role may look.
//
//   node --test frontend/tests/appSearch.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { load } from './helpers/load.mjs';

const { searchAll } = await load('appSearch.ts');

const data = {
    artworks: [{ id: 'a1', title: 'Monsoon Window', artist: 'Almas Ali', customId: 'VAY-100', status: 'Available', imageUrls: [] }],
    contacts: [{ id: 'c1', name: 'Meera Kapoor', phone: '98200 12345', email: 'meera@example.com' }],
    inquiries: [{ id: 'i1', customerName: 'Arjun Mehta', customerPhone: '9810007919', inquiryNumber: 'INQ-26-101', notes: 'Wants the monsoon piece', status: 'New' }],
    invoices: [{ id: 'd1', number: 'INV/26-27/0001', party: { name: 'Meera Kapoor', phone: '', gstin: '' }, status: 'Issued' }],
    collections: [], catalogs: [],
};
const all = () => true;

test('every typed word must match, in any field and any case', () => {
    assert.deepEqual(searchAll('monsoon', data, all).map(h => h.id), ['a1', 'i1']);
    assert.deepEqual(searchAll('almas window', data, all).map(h => h.id), ['a1']);
    assert.deepEqual(searchAll('MEERA', data, all).map(h => h.kind), ['contact', 'invoice']);
    assert.deepEqual(searchAll('   ', data, all), []);
});

test('phone numbers match with or without spaces', () => {
    assert.deepEqual(searchAll('9820012345', data, all).map(h => h.id), ['c1']);
    assert.deepEqual(searchAll('98100 07919', data, all).map(h => h.id), ['i1']);
});

test('records on screens the role cannot open are left out', () => {
    assert.deepEqual(searchAll('meera', data, view => view !== 'invoice').map(h => h.kind), ['contact']);
});
