// Starts the real Worker with `wrangler dev --local` (workerd), so tests can
// exercise Durable Objects, which the lighter getPlatformProxy harness cannot
// run. Gives back a fetch client with a cookie jar per simulated browser.
import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';

const frontend = fileURLToPath(new URL('../..', import.meta.url));
const wranglerBin = join(dirname(createRequire(import.meta.url).resolve('wrangler/package.json')), 'bin', 'wrangler.js');
const TASKKILL = join(process.env.SystemRoot || String.raw`C:\Windows`, 'System32', 'taskkill.exe');

const runWrangler = (args, opts = {}) =>
    execFileSync(process.execPath, [wranglerBin, ...args], { cwd: frontend, encoding: 'utf8', ...opts });

/** A port nothing is listening on right now, chosen by the system. */
function freePort() {
    return new Promise((resolve, reject) => {
        const server = createServer();
        server.unref();
        server.on('error', reject);
        server.listen(0, '127.0.0.1', () => {
            const { port } = server.address();
            server.close(() => resolve(port));
        });
    });
}

/** Ends a wrangler process. On Windows, killing wrangler leaves its workerd child running, so end the whole tree. */
function stopTree(child) {
    if (process.platform === 'win32') {
        try { execFileSync(TASKKILL, ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* already gone */ }
    } else {
        child.kill();
    }
}

/**
 * Starts `wrangler dev` and waits until it is ready. Gives back the process,
 * its address and its log (which keeps growing while it runs).
 */
async function spawnWorker(persistDir, { port, inspectorPort, vars }) {
    const fixedPorts = port !== undefined;
    // With many test files starting at once, workerd occasionally dies while
    // starting (seen on Windows). That is the machine, not the code under
    // test: start it again, on fresh ports, a couple of times.
    for (let attempt = 1; ; attempt++) {
        // Free ports by default, so test files running side by side never collide.
        if (!fixedPorts || attempt > 1) {
            [port, inspectorPort] = await Promise.all([freePort(), freePort()]); // NOSONAR: each retry needs the previous one to have failed
        }
        const origin = `http://127.0.0.1:${port}`;
        const child = spawn(process.execPath, [wranglerBin, 'dev', '-c', 'wrangler.json', '--local',
            '--persist-to', persistDir, '--port', String(port), '--inspector-port', String(inspectorPort), '--test-scheduled',
            '--var', `AUTH_ORIGINS:${origin}`, '--var', 'PLATFORM_ENV:development', '--var', 'ADMIN_REQUIRE_2FA:off',
            '--var', `PAYMENT_SECRETS_KEY:${randomBytes(32).toString('base64')}`,
            '--var', `BETTER_AUTH_SECRET:${randomBytes(32).toString('base64')}`,
            ...Object.entries(vars).flatMap(([k, v]) => ['--var', `${k}:${v}`]),
        ], { cwd: frontend, stdio: ['ignore', 'pipe', 'pipe'] });
        const run = { child, origin, log: '' };
        child.stdout.on('data', d => { run.log += d; });
        child.stderr.on('data', d => { run.log += d; });

        if (await ready(run)) return run; // NOSONAR: each retry needs the previous one to have failed
        const why = child.exitCode === null ? 'did not start' : 'exited';
        stopTree(child);
        if (attempt >= 3) throw new Error(`wrangler dev ${why}: ${run.log.slice(-1500)}`);
    }
}

/** True once wrangler says it is ready; false if it exits or 90 s pass. */
async function ready(run) {
    const deadline = Date.now() + 90_000;
    while (Date.now() < deadline && !/Ready on/.test(run.log) && run.child.exitCode === null) {
        await new Promise(r => setTimeout(r, 400)); // NOSONAR: polling
    }
    return /Ready on/.test(run.log);
}

/** Waits for the first request to succeed (workerd finishes wiring up bindings). */
async function firstResponse(origin) {
    for (let i = 0; i < 40; i++) {
        try {
            if ((await fetch(`${origin}/api/v2/public/login-methods`)).ok) return; // NOSONAR: polling
        } catch { /* not up yet */ }
        await new Promise(r => setTimeout(r, 500)); // NOSONAR: polling
    }
}

/**
 * Applies the platform migrations to a fresh local database, creates one
 * provider admin, and starts the Worker. With `storage` (a folder), starts on
 * what that folder holds instead, untouched: nothing at all when it is empty.
 */
export async function startDevWorker({ port, inspectorPort, adminEmail = 'admin@example.com', adminPassword = 'provider-admin-password', seedLegacy, vars = {}, storage } = {}) {
    const persistDir = storage ?? mkdtempSync(join(tmpdir(), 'as-dev-'));

    /** Runs SQL against a local D1 database in this test's storage. */
    const execSql = (binding, sql) => {
        const file = join(persistDir, `seed-${Date.now()}.sql`);
        writeFileSync(file, Array.isArray(sql) ? sql.map(s => `${s};`).join('\n') : sql);
        return runWrangler(['d1', 'execute', binding, '--local', '-c', 'wrangler.json', '--persist-to', persistDir, '--file', file, '--json'], { stdio: 'pipe' });
    };

    // Seeding happens before the Worker starts, so nothing else holds the
    // database files.
    if (seedLegacy?.sql) execSql('VAYU_DB', seedLegacy.sql);
    for (const [key, value] of seedLegacy?.kv ?? []) {
        const text = typeof value === 'string' ? value : JSON.stringify(value);
        runWrangler(['kv', 'key', 'put', key, text, '--binding', 'VAYU_KV', '--local', '-c', 'wrangler.json', '--persist-to', persistDir], { stdio: 'pipe' });
    }

    if (!storage) {
        runWrangler(['d1', 'migrations', 'apply', 'PLATFORM_DB', '--local', '-c', 'wrangler.json', '--persist-to', persistDir], { stdio: 'pipe' });
        execFileSync(process.execPath, [join(frontend, 'scripts/create-provider-admin.mjs'),
            '--email', adminEmail, '--name', 'Test Admin', '--persist-to', persistDir],
            { cwd: frontend, stdio: 'pipe', env: { ...process.env, ADMIN_PASSWORD: adminPassword } });
    }

    const run = await spawnWorker(persistDir, { port, inspectorPort, vars });
    const { origin } = run;
    if (!vars.RESTORE_FROM) await firstResponse(origin); // while restoring, every request is refused

    /** One simulated browser: its own cookie jar. */
    function browser() {
        const jar = new Map();
        return {
            jar,
            async call(path, { method = 'GET', body, headers = {} } = {}) {
                const h = new Headers(headers);
                if (jar.size) h.set('Cookie', [...jar].map(([k, v]) => `${k}=${v}`).join('; '));
                if (body !== undefined) h.set('Content-Type', 'application/json');
                if (method !== 'GET' && !h.has('Origin')) h.set('Origin', origin);
                // '/api/…' is used as is (the app's routes); anything else is under /api/v2.
                const res = await fetch(path.startsWith('/api/') ? `${origin}${path}` : `${origin}/api/v2${path}`, {
                    method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual',
                });
                for (const c of res.headers.getSetCookie?.() ?? []) {
                    const [pair] = c.split(';');
                    const i = pair.indexOf('=');
                    const value = pair.slice(i + 1);
                    if (value === '' || /max-age=0/i.test(c)) jar.delete(pair.slice(0, i));
                    else jar.set(pair.slice(0, i), value);
                }
                const text = await res.text();
                let json = null;
                try { json = JSON.parse(text); } catch { /* not JSON */ }
                return { status: res.status, body: json, text, location: res.headers.get('Location') };
            },
            signIn(email, password) {
                return this.call('/auth/sign-in/email', { method: 'POST', body: { email, password } });
            },
        };
    }

    return {
        origin,
        browser,
        log: () => run.log,
        /** Rows from SQL run against a local D1 database. Stop the Worker first: it holds the files while running. */
        query(binding, sql) {
            const out = JSON.parse(execSql(binding, sql));
            return out[0]?.results ?? [];
        },
        /**
         * Emails "sent" so far. Locally the send_email binding writes each
         * message's text to a file and logs where; this reads them back.
         */
        emails() {
            const plain = run.log.replace(/\u001b\[[0-9;]*m/g, '');
            const out = [];
            for (const block of plain.split('send_email binding called with MessageBuilder:').slice(1)) {
                const to = /^To: (.+)$/m.exec(block)?.[1]?.trim();
                const subject = /^Subject: (.+)$/m.exec(block)?.[1]?.trim();
                const file = /^Text: (.+\.txt)\s*$/m.exec(block)?.[1]?.trim();
                out.push({ to, subject, text: file ? readFileSync(file, 'utf8') : '' });
            }
            return out;
        },
        /** Reads from the legacy shared database (after the Worker stops). */
        queryLegacy(sql) {
            const out = execSql('VAYU_DB', sql);
            const parsed = JSON.parse(out.slice(out.indexOf('[')));
            return parsed[0]?.results ?? [];
        },
        /** Stops the Worker; storage stays so it can still be inspected. */
        async stop() {
            if (run.child.exitCode === null) {
                stopTree(run.child);
                await new Promise(r => setTimeout(r, 500));
            }
        },
        cleanup() {
            try { rmSync(persistDir, { recursive: true, force: true }); } catch { /* windows file locks */ }
        },
    };
}

/**
 * Wait until a burst of requests fits inside one rate-limit minute. Wrangler's local
 * limiter counts in fixed clock minutes and forgets every count when one ends, so a
 * burst that crosses a minute boundary would never be refused.
 */
export async function freshLimitWindow(spareMs = 20_000) {
    const left = 60_000 - (Date.now() % 60_000);
    if (left < spareMs) await new Promise(r => setTimeout(r, left + 100));
}

export { frontend, readFileSync };
