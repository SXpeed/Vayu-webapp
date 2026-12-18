// Catalog PDF titles shrink to fit the page instead of running off the edge.
//
//   node --test frontend/tests/catalogTitleFit.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { jsPDF } from 'jspdf';
import { load } from './helpers/load.mjs';

const { titleFit, TITLE_PT, TITLE_SPACING_MM, PAGE_W_MM } = await load('views/CatalogStudio/catalogLayout.ts');

const fittedWidth = (title) => {
    const doc = new jsPDF({ unit: 'mm', format: 'a4' });
    doc.setFont('times', 'normal');
    doc.setFontSize(TITLE_PT);
    const fit = titleFit(doc.getTextWidth(title), title.length);
    doc.setFontSize(TITLE_PT * fit);
    return { fit, width: doc.getTextWidth(title) + TITLE_SPACING_MM * fit * title.length };
};

test('a long title shrinks to the space between the margins', () => {
    const { fit, width } = fittedWidth('ART DECO MILKY SKYSCRAPER GLASS');
    assert.ok(fit < 1);
    assert.ok(width <= PAGE_W_MM - 26 + 0.01, `width ${width}mm`);
});

test('a short title keeps its full size', () => {
    assert.equal(fittedWidth('VASE').fit, 1);
});
