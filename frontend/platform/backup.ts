// The nightly backup, and putting one back (docs/RECOVERY.md).
//
// Once a night, from 2 am in India, everything the business can't lose is
// copied to a bucket in another account (S3 API), so losing this Cloudflare
// account doesn't lose the data:
//
//   data/<run>/<store>/…jsonl.gz   a new folder each night: the platform
//                                  database, the original app's, every
//                                  organization's own, KV, and the list of files
//   data/<run>/manifest.json       written last: a run without one isn't complete
//   files/<key>                    each uploaded file, copied once
//
// Nothing here overwrites or deletes in that bucket, so it can be locked
// there, and its own lifecycle rule removes old data/ folders. The work is
// cut into parts: the cron carries on where the last run stopped.
//
// Left out on purpose: sign-ins and other short-lived records (a stolen
// backup signs nobody in) and the Worker's secrets (docs/RECOVERY.md says
// where those are kept).
//
// shortcut: a file deleted in the app stays in the backup bucket, remove it
// there when the law asks for a real erasure (docs/RECOVERY.md).

import type { Env } from '../workerEnv';
import { orgDatabase } from '../orgStorage';
import { upsert } from './jobs';

const HOUR = 3_600_000;
const STATE_KEY = 'backup';
/** The night changes at 20:30 UTC: 2 am in India. */
const NIGHT_STARTS = 3.5 * HOUR;
/** Work per cron run (they come every 10 minutes), well inside the Worker's time, CPU and memory limits. */
const RUN_MS = 4 * 60_000;
const RUN_CHARS = 60_000_000;
const PART_CHARS = 6_000_000;
const PAGE_CHARS = 1_500_000;
/** A list of files is short to write but slow to put back, so its parts are cut by count. */
const FILES_PER_PART = 500;
const LATE_MS = 48 * HOUR;

/** Tables whose rows are left out; the empty table still comes back. */
const TEMPORARY_TABLES = new Set(['session', 'verification', 'rateLimit']);
/** KV records left out, besides everything that expires by itself. */
const TEMPORARY_KEYS = /^(org:[^:]+:)?(auth:(session|devices|revoked):|presence:|schema-setup:|restore:)/;

// ── The bucket ────────────────────────────────────────────────────────────

const bytes = (s: string) => new TextEncoder().encode(s);
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');

async function hmac(key: BufferSource, message: string): Promise<ArrayBuffer> {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return crypto.subtle.sign('HMAC', k, bytes(message));
}

interface Signing { keyId: string; secret: string; region?: string; now?: Date; headers?: Record<string, string> }

/** The headers of a signed S3 request (AWS Signature Version 4) to an address without a query. */
export async function signS3(method: string, url: URL, { keyId, secret, region = 'auto', now = new Date(), headers = {} }: Signing): Promise<Record<string, string>> {
  const time = now.toISOString().replace(/[-:]|\.\d+/g, '');
  const all: Record<string, string> = { host: url.host, 'x-amz-content-sha256': 'UNSIGNED-PAYLOAD', 'x-amz-date': time, ...headers };
  const names = Object.keys(all).sort((a, b) => (a < b ? -1 : 1));
  const canonical = [method, url.pathname, '', ...names.map(n => `${n}:${all[n]}`), '', names.join(';'), all['x-amz-content-sha256']].join('\n');
  const scope = [time.slice(0, 8), region, 's3', 'aws4_request'];
  let key: BufferSource = bytes(`AWS4${secret}`);
  for (const part of scope) key = await hmac(key, part); // NOSONAR: each key is made from the one before
  const digest = hex(await crypto.subtle.digest('SHA-256', bytes(canonical)));
  const signature = hex(await hmac(key, ['AWS4-HMAC-SHA256', time, scope.join('/'), digest].join('\n')));
  const { host: _host, ...sent } = all; // fetch sets the host itself
  return { ...sent, Authorization: `AWS4-HMAC-SHA256 Credential=${keyId}/${scope.join('/')}, SignedHeaders=${names.join(';')}, Signature=${signature}` };
}

/** A key as an address path, encoded the way S3 signatures expect. */
const encodeKey = (key: string) => key.split('/')
  .map(s => encodeURIComponent(s).replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)).join('/');

type Body = ArrayBuffer | string | ReadableStream;

/** The backup bucket, or null while it isn't set up. */
function backupBucket(env: Env) {
  const { BACKUP_URL: base, BACKUP_KEY_ID: keyId, BACKUP_KEY_SECRET: secret } = env;
  if (!base || !keyId || !secret) return null;

  /** One request, tried three times. The body is made afresh for each try: a stream can only be sent once. */
  const call = async (method: string, key: string, body?: () => Promise<Body>): Promise<Response> => {
    const url = new URL(`${base.replace(/\/+$/, '')}/${encodeKey(key)}`);
    for (let attempt = 1; ; attempt++) {
      try {
        const res = await fetch(url, { method, headers: await signS3(method, url, { keyId, secret }), body: await body?.() }); // NOSONAR: one try after another
        if (res.status < 500 || attempt === 3) return res;
        await res.body?.cancel();
      } catch (e) {
        if (attempt === 3) throw e;
      }
      await new Promise(r => setTimeout(r, attempt * 1000));
    }
  };
  const refused = async (res: Response, key: string) => {
    const code = /<Code>(\w+)<\/Code>/.exec(await res.text())?.[1] ?? '';
    return Object.assign(new Error(`The backup bucket answered ${res.status} ${code} for ${key}`), { code });
  };

  return {
    async put(key: string, body: () => Promise<Body>): Promise<void> {
      const res = await call('PUT', key, body);
      if (!res.ok) throw await refused(res, key);
      await res.body?.cancel();
    },
    async get(key: string): Promise<Response | null> {
      const res = await call('GET', key);
      if (res.ok) return res;
      if (res.status !== 404) throw await refused(res, key);
      await res.body?.cancel();
      return null;
    },
  };
}
type BackupBucket = NonNullable<ReturnType<typeof backupBucket>>;

/** Runs `work` on each item, a few at a time (a Worker has six connections). */
async function inGroups<T>(items: T[], work: (item: T) => Promise<unknown>): Promise<void> {
  for (let i = 0; i < items.length; i += 5) await Promise.all(items.slice(i, i + 5).map(work)); // NOSONAR: group after group
}

const through = (stream: ReadableStream, transform: CompressionStream | DecompressionStream) => new Response(stream.pipeThrough(transform));

// ── Copying ───────────────────────────────────────────────────────────────

interface TablePlace { table: string; after: number | null; counts: Record<string, number> }
/** Where a store carries on: a table and row, a KV cursor, or the last file. */
type Place = TablePlace | string;
interface Page { lines: string[]; next: Place | null }

const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;

/** The database behind a store's name. */
function databaseOf(env: Env, store: string): D1Database {
  if (store === 'platform') return env.PLATFORM_DB!;
  if (store === 'original') return env.VAYU_DB;
  return orgDatabase(env.ORG_APP_DB!, store.slice('org-'.length));
}

/**
 * A database, table by table in the order they were made (so a row's parent
 * always comes back before it), then the row counts, indexes and triggers.
 */
async function* databasePages(db: D1Database, from: TablePlace | null): AsyncGenerator<Page> {
  const { results: objects } = await db.prepare(
    `SELECT type, name, sql FROM sqlite_master
     WHERE sql IS NOT NULL AND substr(name, 1, 7) <> 'sqlite_' AND substr(name, 1, 4) <> '_cf_' ORDER BY rowid`,
  ).all<{ type: string; name: string; sql: string }>();
  const tables = objects.filter(o => o.type === 'table');
  const start = from ? tables.findIndex(t => t.name === from.table) : 0;
  if (start < 0) throw new Error(`Table ${from!.table} went away during the backup`);
  const counts = { ...from?.counts };
  for (const { name, sql } of tables.slice(start)) {
    let after = name === from?.table ? from.after : null;
    let limit = 50;
    let more = true;
    while (more) {
      const [columns, ...rows] = await db.prepare(`SELECT rowid AS rowid, * FROM ${quoted(name)} WHERE rowid > ? ORDER BY rowid LIMIT ?`) // NOSONAR: page after page
        .bind(after ?? Number.MIN_SAFE_INTEGER, TEMPORARY_TABLES.has(name) ? 0 : limit).raw({ columnNames: true });
      if (rows.some(row => row.some(v => v !== null && typeof v === 'object'))) throw new Error(`Table ${name} holds binary values, which the backup can't store yet`);
      const lines = rows.map(row => JSON.stringify(row));
      lines.unshift(JSON.stringify({ table: name, columns, create: after === null ? sql : undefined }));
      more = rows.length === limit;
      after = rows.length ? Number(rows.at(-1)![0]) : after;
      counts[name] = (counts[name] ?? 0) + rows.length;
      yield { lines, next: { table: name, after, counts: { ...counts } } };
      // Rows of very different sizes: the next page is sized from this one.
      const size = lines.reduce((n, l) => n + l.length, 0);
      limit = Math.min(1000, Math.max(1, Math.floor(limit * PAGE_CHARS / size)));
    }
  }
  yield { lines: [JSON.stringify({ counts, then: objects.filter(o => o.type !== 'table') })], next: null };
}

async function* kvPages(kv: KVNamespace, cursor: string | null): AsyncGenerator<Page> {
  do {
    const page = await kv.list({ cursor, limit: 100 }); // NOSONAR: page after page
    const keys = page.keys.filter(k => !k.expiration && !TEMPORARY_KEYS.test(k.name));
    const values = keys.length ? await kv.get(keys.map(k => k.name), 'text') : new Map<string, string | null>(); // NOSONAR
    cursor = page.list_complete ? null : page.cursor;
    yield {
      lines: keys.filter(k => values.get(k.name) != null).map(k => JSON.stringify({ kv: k.name, value: values.get(k.name), metadata: k.metadata })),
      next: cursor,
    };
  } while (cursor);
}

/** Copies the files uploaded since the last complete backup, and lists them all. */
async function* filePages(files: R2Bucket, bucket: BackupBucket, since: number, after: string | null): AsyncGenerator<Page> {
  do {
    const page = await files.list({ startAfter: after ?? undefined, limit: 100, include: ['httpMetadata', 'customMetadata'] } as R2ListOptions); // NOSONAR: page after page
    await inGroups(page.objects.filter(o => o.uploaded.getTime() >= since), async ({ key }) => { // NOSONAR
      let gone = false;
      await bucket.put(`files/${key}`, async () => {
        const file = await files.get(key);
        gone = !file;
        return file ? file.body.pipeThrough(new FixedLengthStream(file.size)) : '';
      }).catch(e => {
        // A locked file is there already (names are never reused).
        if (e.code !== 'ObjectLockedByBucketPolicy') throw e;
      });
      if (gone) console.log(`backup: ${key} was deleted while it was being copied`);
    });
    after = page.truncated ? page.objects.at(-1)!.key : null;
    yield { lines: page.objects.map(o => JSON.stringify({ file: o.key, http: o.httpMetadata, custom: o.customMetadata })), next: after };
  } while (after);
}

interface BackupState {
  night: string;
  /** The run's folder under data/ (UTC). */
  run: string;
  startedAt: number;
  savedAt: number;
  finishedAt: number | null;
  /** Stores still to copy, and where the first one carries on. */
  todo: string[];
  place: Place | null;
  parts: string[];
  /** The last complete run, and the bucket it went to. */
  last: { run: string; startedAt: number; finishedAt: number; url: string } | null;
}

async function readState(db: D1Database): Promise<BackupState | null> {
  const row = await db.prepare('SELECT value FROM platform_settings WHERE key = ?').bind(STATE_KEY).first<{ value: string }>();
  try { return row ? JSON.parse(row.value) as BackupState : null; } catch { return null; }
}

const save = (db: D1Database, state: BackupState) => upsert(db, STATE_KEY, { ...state, savedAt: Date.now() }).run();

/** Copies one part of the first store in `todo`, and moves the state past it. */
async function copyPart(env: Env, bucket: BackupBucket, state: BackupState, stopAt: number): Promise<number> {
  const [store] = state.todo;
  let pages: AsyncGenerator<Page>;
  if (store === 'kv') pages = kvPages(env.VAYU_KV, state.place as string | null);
  // Files uploaded since the last complete run into this same bucket (a minute earlier, for clocks that differ).
  else if (store === 'files') pages = filePages(env.VAYU_R2, bucket, state.last?.url === env.BACKUP_URL ? state.last!.startedAt - 60_000 : 0, state.place as string | null);
  else pages = databasePages(databaseOf(env, store), state.place as TablePlace | null);

  const lines: string[] = [];
  let size = 0;
  let next: Place | null = null;
  for await (const page of pages) {
    lines.push(...page.lines);
    size += page.lines.reduce((n, l) => n + l.length, 0);
    next = page.next;
    if (size > PART_CHARS || (store === 'files' && lines.length >= FILES_PER_PART) || Date.now() > stopAt) break;
  }
  const name = `data/${state.run}/${store}/${Date.now()}.jsonl.gz`;
  const packed = await through(new Response(lines.join('\n')).body!, new CompressionStream('gzip')).arrayBuffer();
  await bucket.put(name, async () => packed);
  state.parts.push(name);
  state.place = next;
  if (next === null) state.todo.shift();
  return size;
}

/** The cron's job: starts the night's backup when it is due, and carries on a started one. */
export async function runBackup(env: Env, db: D1Database): Promise<void> {
  const bucket = backupBucket(env);
  if (!bucket) return;
  const now = Date.now();
  const night = new Date(now + NIGHT_STARTS).toISOString().slice(0, 10);
  let state = await readState(db);
  // A run that has not moved for hours can't be carried on: start again.
  const stuck = !!state && !state.finishedAt && now - state.savedAt > 3 * HOUR;
  if (!state || stuck || (state.finishedAt && state.night !== night)) {
    const { results } = await db.prepare('SELECT id FROM organizations ORDER BY created_at').all<{ id: string }>();
    state = {
      night, run: new Date(now).toISOString().slice(0, 16).replace(':', ''), startedAt: now, savedAt: now, finishedAt: null,
      todo: ['platform', 'original', ...results.map(o => `org-${o.id}`), 'kv', 'files'], place: null, parts: [], last: state?.last ?? null,
    };
  }
  if (!state.finishedAt) {
    let copied = 0;
    while (state.todo.length && copied < RUN_CHARS && Date.now() < now + RUN_MS) {
      copied += await copyPart(env, bucket, state, now + RUN_MS); // NOSONAR: part after part, the state moves only past finished ones
      await save(db, state); // NOSONAR
    }
    if (!state.todo.length) {
      const { run, startedAt, parts } = state;
      const finishedAt = Date.now();
      await bucket.put(`data/${run}/manifest.json`, async () => JSON.stringify({ version: 1, startedAt, finishedAt, parts }));
      state.finishedAt = finishedAt;
      state.last = { run, startedAt, finishedAt, url: env.BACKUP_URL! };
      await save(db, state);
    }
  }
  // Failing here gets the provider an email (jobs.ts).
  if (state.last && now - state.last.finishedAt > LATE_MS) throw new Error(`No complete backup since ${new Date(state.last.finishedAt).toISOString()}`);
}

/** For System health. */
export async function backupHealth(env: Env, db: D1Database): Promise<{ ok: boolean; detail: string }> {
  if (!backupBucket(env)) return { ok: false, detail: 'Not set up — BACKUP_URL, BACKUP_KEY_ID and BACKUP_KEY_SECRET are missing (docs/RECOVERY.md)' };
  const last = (await readState(db))?.last;
  if (!last) return { ok: false, detail: 'Set up; the first backup has not finished yet' };
  const hours = Math.round((Date.now() - last.finishedAt) / HOUR);
  return { ok: hours <= 36, detail: `Last complete backup ${hours} hours ago (${last.run} UTC)` };
}

// ── Putting one back ──────────────────────────────────────────────────────

async function exists(db: D1Database, name: string): Promise<boolean> {
  return !!await db.prepare('SELECT 1 FROM sqlite_master WHERE name = ?').bind(name).first();
}

async function hasRows(db: D1Database, table: string): Promise<boolean> {
  return await exists(db, table) && !!await db.prepare(`SELECT 1 FROM ${quoted(table)} LIMIT 1`).first();
}

async function createTable(db: D1Database, name: string, sql: string): Promise<void> {
  // Rows already there came from an earlier try at this same part: keep them.
  // Wrangler's list of applied migrations must match the tables, so it always comes from the backup.
  if (name !== 'd1_migrations' && await hasRows(db, name)) return;
  await db.batch([db.prepare(`DROP TABLE IF EXISTS ${quoted(name)}`), db.prepare(sql)]);
}

type Line = { table: string; columns: string[]; create?: string } | { counts: Record<string, number>; then: { name: string; sql: string }[] } | unknown[];

async function restoreRows(db: D1Database, store: string, lines: string[]): Promise<void> {
  let insert = '';
  let batch: D1PreparedStatement[] = [];
  let size = 0;
  const flush = async () => {
    if (batch.length) await db.batch(batch);
    batch = [];
    size = 0;
  };
  for (const text of lines) {
    const line = JSON.parse(text) as Line;
    if (Array.isArray(line)) {
      batch.push(db.prepare(insert).bind(...line));
      size += text.length;
      if (batch.length >= 100 || size > PAGE_CHARS) await flush(); // NOSONAR: in order, a row's parent first
      continue;
    }
    await flush(); // NOSONAR
    if ('table' in line) {
      if (line.create) await createTable(db, line.table, line.create); // NOSONAR
      // With the row's own number, so a part done twice adds nothing.
      insert = `INSERT OR IGNORE INTO ${quoted(line.table)} (${line.columns.map(quoted).join(', ')}) VALUES (${line.columns.map(() => '?').join(', ')})`;
      continue;
    }
    for (const [table, expected] of Object.entries(line.counts)) {
      const found = await db.prepare(`SELECT COUNT(*) AS n FROM ${quoted(table)}`).first<number>('n'); // NOSONAR
      if (found !== expected) throw new Error(`${store}: ${table} has ${found} rows, the backup has ${expected}`);
    }
    for (const o of line.then) if (!await exists(db, o.name)) await db.prepare(o.sql).run(); // NOSONAR
  }
  await flush();
}

async function restorePart(env: Env, bucket: BackupBucket, name: string): Promise<void> {
  const part = await bucket.get(name);
  if (!part) throw new Error(`${name} is missing from the backup`);
  const text = await through(part.body!, new DecompressionStream('gzip')).text();
  const lines = text ? text.split('\n') : [];
  const store = name.split('/')[2];
  if (store === 'kv') {
    await inGroups(lines, async text => {
      const { kv, value, metadata } = JSON.parse(text) as { kv: string; value: string; metadata?: unknown };
      await env.VAYU_KV.put(kv, value, metadata ? { metadata } : undefined);
    });
  } else if (store === 'files') {
    await inGroups(lines, async text => {
      const { file, http, custom } = JSON.parse(text) as { file: string; http?: R2HTTPMetadata; custom?: Record<string, string> };
      const copy = await bucket.get(`files/${file}`);
      if (copy) await env.VAYU_R2.put(file, copy.body, { httpMetadata: http, customMetadata: custom });
      else console.error(`restore: ${file} is not in the backup`);
    });
  } else {
    await restoreRows(databaseOf(env, store), store, lines);
  }
}

/**
 * Puts the backup named in RESTORE_FROM into this deployment, a few parts per
 * cron run. Only into an empty one: it never replaces what is there.
 */
export async function runRestore(env: Env): Promise<void> {
  const run = env.RESTORE_FROM!;
  const bucket = backupBucket(env);
  if (!bucket || !env.PLATFORM_DB) throw new Error('RESTORE_FROM also needs PLATFORM_DB, BACKUP_URL, BACKUP_KEY_ID and BACKUP_KEY_SECRET');
  const manifest = await (await bucket.get(`data/${run}/manifest.json`))?.json<{ parts: string[] }>();
  if (!manifest) throw new Error(`There is no complete backup called ${run}`);
  const { parts } = manifest;
  const progressKey = `restore:${run}`;
  const saved = await env.VAYU_KV.get(progressKey);
  if (saved === null && await hasRows(env.PLATFORM_DB, 'user')) throw new Error('This deployment already has accounts. A backup only goes into an empty one');
  const stopAt = Date.now() + RUN_MS;
  let done = Number(saved ?? 0);
  try {
    for (; done < parts.length && Date.now() < stopAt; done++) await restorePart(env, bucket, parts[done]); // NOSONAR: in order
  } finally {
    await env.VAYU_KV.put(progressKey, String(done));
  }
  console.log(done < parts.length ? `restore ${run}: ${done} of ${parts.length} parts done` : `restore ${run}: finished. Remove RESTORE_FROM and deploy again.`);
}
