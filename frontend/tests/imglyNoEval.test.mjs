// The eval-free ndarray stand-in (vite.config.ts) behaves like imgly's bundled
// ndarray, so background removal works without CSP 'unsafe-eval'.
//
//   node --test frontend/tests/imglyNoEval.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(import.meta.dirname, '..');
const config = fs.readFileSync(path.join(root, 'vite.config.ts'), 'utf8');
const safe = (0, eval)(config.match(/const SAFE_NDARRAY = `([\s\S]*?)`;/)[1]).default;

// The real ndarray, cut out of imgly's bundle (everything before its first use).
const dist = fs.readFileSync(path.join(root, 'node_modules/@imgly/background-removal/dist/index.mjs'), 'utf8');
const realFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'nd-')), 'real.mjs');
fs.writeFileSync(realFile, dist.slice(0, dist.indexOf('var import_ndarray2')).replace(/^import .*$/gm, '') + '\nexport default require_ndarray();');
const real = (await import(pathToFileURL(realFile).href)).default;

test('stand-in reads and writes the same cells as ndarray', () => {
    for (const shape of [[3, 5, 4], [1, 3, 4, 6], [7, 2, 1]]) {
        const n = shape.reduce((a, b) => a * b);
        const a = new Float32Array(n), b = new Float32Array(n);
        const A = real(a, shape), B = safe(b, shape);
        const index = (k) => shape.map((_, i) => Math.floor(k / shape.slice(i + 1).reduce((x, y) => x * y, 1)) % shape[i]);
        for (let k = 0; k < n; k++) { A.set(...index(k), k * 1.5); B.set(...index(k), k * 1.5); }
        for (let k = 0; k < n; k++) assert.equal(B.get(...index(k)), A.get(...index(k)));
        assert.deepEqual(b, a);
        assert.deepEqual(B.shape, A.shape);
    }
});
