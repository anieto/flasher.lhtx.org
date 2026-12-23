/**
 * Regenerates public/bootloaders.json: which OTAFIX bootloader packages Lasso
 * will install, each pinned to a GitHub release asset with its SHA-256.
 *
 * flasher.meshcore.io offers an OTAFIX bootloader per nRF52 board (see
 * reduceBootloader in src/boards.js) and serves the files itself, with no
 * published checksum. Every one of those files is a byte-for-byte copy of a
 * release asset of oltaco/Adafruit_nRF52_Bootloader_OTAFIX, whose digests
 * GitHub does publish. This script downloads each flasher file, hashes it,
 * and keeps it only if a release asset has exactly that SHA-256. Lasso then
 * downloads the GitHub asset (through the site's relay) and checks it
 * against that hash, the same way it treats MeshCore firmware.
 *
 *   node scripts/sync-bootloaders.mjs           write public/bootloaders.json
 *   node scripts/sync-bootloaders.mjs --check   exit 1 if it would change
 *
 * Run it after `npm run boards` moves the board list.
 */

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { BOOTLOADER_REPO, isValidBootloaderAsset, isValidBootloaderTag } from '../src/releases.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const BOARDS = join(root, 'public', 'boards.json');
const OUT = join(root, 'public', 'bootloaders.json');
const FLASHER_FILES = 'https://flasher.meshcore.io/firmware/';

async function fetchOk(url, init) {
  const res = await fetch(url, init);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res;
}

async function releaseAssets() {
  const headers = { accept: 'application/vnd.github+json', 'user-agent': 'lasso sync-bootloaders' };
  if (process.env.GITHUB_TOKEN) headers.authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const releases = await (await fetchOk(`https://api.github.com/repos/${BOOTLOADER_REPO}/releases?per_page=50`, { headers })).json();
  const bySha = new Map();
  for (const r of releases) {
    if (r.draft || r.prerelease || !isValidBootloaderTag(r.tag_name)) continue;
    for (const a of r.assets ?? []) {
      const m = /^sha256:([0-9a-f]{64})$/.exec(a.digest ?? '');
      if (!m || !isValidBootloaderAsset(a.name)) continue;
      // Releases come newest first; keep the first (newest) copy of a file.
      if (!bySha.has(m[1])) bySha.set(m[1], { tag: r.tag_name, asset: a.name, size: a.size });
    }
  }
  return bySha;
}

export async function syncBootloaders({ check = false } = {}) {
  const boards = JSON.parse(readFileSync(BOARDS, 'utf8')).boards;
  const wanted = [...new Set(boards.flatMap((b) => b.bootloader?.files ?? []))].sort();
  const bySha = await releaseAssets();

  const files = {};
  const unmatched = [];
  for (const name of wanted) {
    const bytes = new Uint8Array(await (await fetchOk(FLASHER_FILES + encodeURIComponent(name))).arrayBuffer());
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const hit = bySha.get(sha256);
    if (!hit || hit.size !== bytes.length) {
      unmatched.push(name);
      continue;
    }
    files[name] = {
      tag: hit.tag,
      asset: hit.asset,
      size: hit.size,
      sha256,
      upstream: `https://github.com/${BOOTLOADER_REPO}/releases/download/${hit.tag}/${hit.asset}`,
    };
  }

  const current = (() => { try { return JSON.parse(readFileSync(OUT, 'utf8')); } catch { return null; } })();
  const boardMap = Object.fromEntries(boards.filter((b) => b.bootloader).map((b) => [b.id, b.bootloader]));
  const same = current && JSON.stringify(current.files) === JSON.stringify(files)
    && JSON.stringify(current.unmatched) === JSON.stringify(unmatched)
    && JSON.stringify(current.boards) === JSON.stringify(boardMap);
  const next = {
    source: {
      repo: BOOTLOADER_REPO,
      matchedAgainst: FLASHER_FILES,
      syncedAt: same ? current.source.syncedAt : new Date().toISOString().slice(0, 10),
    },
    // Which board uses which file, as the board list had it when this was
    // written. The page prefers the live board list's copy; this one covers
    // a live list from a server that predates the bootloader field.
    boards: boardMap,
    files,
    unmatched,
  };
  const text = `${JSON.stringify(next, null, 2)}\n`;
  if (check) {
    if (!same) {
      console.error('public/bootloaders.json is stale; run `node scripts/sync-bootloaders.mjs`');
      process.exit(1);
    }
    console.log('public/bootloaders.json is current');
    return next;
  }
  writeFileSync(OUT, text);
  console.log(`public/bootloaders.json: ${Object.keys(files).length} verified, ${unmatched.length} without a matching GitHub asset${unmatched.length ? `: ${unmatched.join(', ')}` : ''}`);
  return next;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  syncBootloaders({ check: process.argv.includes('--check') }).catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
