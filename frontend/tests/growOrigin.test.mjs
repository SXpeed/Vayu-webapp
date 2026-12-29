import test from 'node:test';
import assert from 'node:assert/strict';
import { growOrigin } from '../appStyle.ts';

test('a page grows from the tapped point, kept within the page', () => {
    assert.equal(growOrigin(150, 100, 200), 25);
    assert.equal(growOrigin(20, 100, 200), 0); // tapped left of the page (the sidebar)
    assert.equal(growOrigin(900, 100, 200), 100);
    assert.equal(growOrigin(10, 0, 0), 50); // a page with no size yet: from the middle
});
