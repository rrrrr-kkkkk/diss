import { Buffer } from 'node:buffer'
import console from 'node:console'
import { readdir, readFile, stat } from 'node:fs/promises'
import process from 'node:process'
import { URL } from 'node:url'
import { gzipSync } from 'node:zlib'

const dist = new URL('../dist/', import.meta.url)
const index = await readFile(new URL('index.html', dist), 'utf8')
const entries = new Set([...index.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((match) => match[1].slice(1)))
if (!entries.size) throw new Error('Could not find any startup assets in index.html.')
let startup = Buffer.byteLength(index)
for (const file of entries) startup += gzipSync(await readFile(new URL(file, dist))).length
const assetPath = new URL('assets/', dist)
const files = await readdir(assetPath)
const total = (await Promise.all(files.map(async (file) => (await stat(new URL(encodeURIComponent(file), assetPath))).size)))
  .reduce((sum, size) => sum + size, 0)
const startupLimit = 160 * 1024
const totalLimit = 2 * 1024 * 1024
console.log(`Startup: ${startup} / ${startupLimit} bytes. Total assets: ${total} / ${totalLimit} bytes.`)
if (startup > startupLimit || total > totalLimit) process.exitCode = 1

