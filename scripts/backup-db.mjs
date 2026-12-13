#!/usr/bin/env node
// Daily JSON export of every public table, via the Supabase REST API.
// Usage: node scripts/backup-db.mjs [outputRoot]
// Reads NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY from the
// environment, or from .env.local next to the project root. Keeps 14 days.
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync, chmodSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const envFile = join(root, '.env.local')
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '')
  }
}
const url = process.env.NEXT_PUBLIC_SUPABASE_URL
const key = process.env.SUPABASE_SERVICE_ROLE_KEY
if (!url || !key) {
  console.error('Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY')
  process.exit(2)
}

const outRoot = resolve(process.argv[2] ?? join(process.env.HOME, 'Ghifar/arsip/backup-wacrm'))
const stamp = new Date().toISOString().slice(0, 10)
const dir = join(outRoot, stamp)
mkdirSync(dir, { recursive: true, mode: 0o700 })
chmodSync(outRoot, 0o700)

const tables = new Set()
const migDir = join(root, 'supabase/migrations')
for (const f of readdirSync(migDir)) {
  const sql = readFileSync(join(migDir, f), 'utf8')
  for (const m of sql.matchAll(/CREATE TABLE(?: IF NOT EXISTS)? (?:public\.)?([a-z_0-9]+)/g)) tables.add(m[1])
}
// Ephemeral / derived tables that are not worth archiving.
for (const skip of ['rate_limit_buckets', 'pending_message_statuses']) tables.delete(skip)

const headers = { apikey: key, Authorization: `Bearer ${key}` }
const PAGE = 1000
const summary = {}
let failed = 0

for (const table of [...tables].sort()) {
  const rows = []
  let expected = null
  try {
    for (let from = 0; ; from += PAGE) {
      const res = await fetch(`${url}/rest/v1/${table}?select=*`, {
        headers: { ...headers, Range: `${from}-${from + PAGE - 1}`, Prefer: 'count=exact' },
      })
      if (res.status === 404) { expected = null; break }
      if (!res.ok && res.status !== 206) throw new Error(`HTTP ${res.status}`)
      const part = await res.json()
      const range = res.headers.get('content-range')
      if (range && range.includes('/')) expected = Number(range.split('/')[1])
      rows.push(...part)
      if (part.length < PAGE) break
    }
    if (expected !== null && rows.length !== expected) throw new Error(`got ${rows.length} rows, expected ${expected}`)
    writeFileSync(join(dir, `${table}.json`), JSON.stringify(rows))
    summary[table] = rows.length
  } catch (err) {
    failed++
    summary[table] = `ERROR: ${err.message}`
    console.error(`[backup] ${table}: ${err.message}`)
  }
}

writeFileSync(join(dir, '_ringkasan.json'), JSON.stringify({ at: new Date().toISOString(), failed, summary }, null, 2))
chmodSync(dir, 0o700)

// Rotate: keep the newest 14 dated folders.
const dated = readdirSync(outRoot).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort()
for (const old of dated.slice(0, Math.max(0, dated.length - 14))) rmSync(join(outRoot, old), { recursive: true, force: true })

console.log(`[backup] ${Object.keys(summary).length} tabel, gagal: ${failed}, lokasi: ${dir}`)
process.exit(failed ? 1 : 0)
