/**
 * Wallpapers: turns the Unsplash originals into what the app serves and
 * rewrites the list in src/utils/wallpapers.ts.
 *
 *   node scripts/build-wallpapers.mjs            (npm run wallpapers)
 *
 * Originals: src/assets/wallpaper/<name>-<11-char id>-unsplash.jpg
 * (not committed), with Unsplash's metadata.txt beside them for the credits.
 * Each one missing from public/wallpapers (or whose original changed since) gets a 2,400px
 * copy and a 480 × 160 header-strip thumbnail, cropped from the top. A photo already in public/wallpapers stays, whether or
 * not its original is still here. To drop one, add its 11-character id to
 * scripts/wallpapers-removed.txt and run this again: its copies are deleted
 * and it is never built again. Needs ImageMagick (`magick`).
 *
 * Our own photos: any other .jpg / .jpeg / .png / .webp in that folder (IMG_0456.jpeg)
 * is built the same way under the id own-<file name> and listed with no
 * credit or link. To drop one, add that id to wallpapers-removed.txt. To put some first in the
 * picker, list their ids in wallpapers-first.txt (in that order); the rest follow A–Z, and
 * any in wallpapers-last.txt go at the very end.
 */
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { cpus } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(root, 'src/assets/wallpaper');
const OUT = join(root, 'public/wallpapers');
const THUMBS = join(OUT, 'thumbs');
const LIST = join(root, 'src/utils/wallpapers.ts');
const THUMB_W = 480, THUMB_H = 160;

const ID = /^(.+)-([A-Za-z0-9_-]{11})$/;

/* Photos taken out: their copies go, and they're skipped from here on */
const removedFile = join(root, 'scripts/wallpapers-removed.txt');
const removed = new Set(existsSync(removedFile)
  ? readFileSync(removedFile, 'utf8').split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'))
  : []);
const isRemoved = id => removed.has(id.match(ID)[2]);

/* Our own photos: own-<file name>, no Unsplash id */
const OWN = /^own-[a-z0-9-]+$/;
const ownId = file => `own-${file.replace(/\.[^.]+$/, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`;
const tidy = s => s.replace(/\s+/g, ' ').trim();

/* Credits, as Unsplash gives them: "Uploaded by: Luca Bravo (@lucabravo) - …" */
const credits = new Map();
const metaFile = join(SRC, 'metadata.txt');
if (existsSync(metaFile)) {
  for (const block of readFileSync(metaFile, 'utf8').split(/\n\s*\n/)) {
    const file = block.match(/^File:\s*(.+)-unsplash\.jpg\s*$/m)?.[1];
    const by = block.match(/^Uploaded by:\s*(.+?)\s*\(@/m)?.[1];
    if (file && by) credits.set(file, tidy(by));
  }
}

/* Names already in the list win, so a credit never changes under a photo */
const source = readFileSync(LIST, 'utf8');
const known = new Map();
for (const m of source.matchAll(/\{ id: '([^']+)', by: '((?:[^'\\]|\\.)*)'/g)) known.set(m[1], m[2].replace(/\\'/g, "'"));

const fromFileName = id => id.match(ID)[1].split('-').map(w => w[0].toUpperCase() + w.slice(1)).join(' ');

mkdirSync(THUMBS, { recursive: true });
const originals = existsSync(SRC)
  ? readdirSync(SRC).filter(f => f.endsWith('-unsplash.jpg')).map(f => f.slice(0, -'-unsplash.jpg'.length)).filter(id => ID.test(id) && !isRemoved(id))
  : [];

const own = existsSync(SRC)
  ? readdirSync(SRC).filter(f => /\.(jpe?g|png|webp)$/i.test(f) && !f.endsWith('-unsplash.jpg')).map(f => ({ id: ownId(f), file: f })).filter(o => !removed.has(o.id))
  : [];

/* Two originals that come to the same id ("photo.jpg" and "photo.webp", "IMG 1.jpg" and
   "img-1.png") would be built over each other, and which one won would be chance: stop and say which */
const sources = [...originals.map(id => ({ id, file: `${id}-unsplash.jpg` })), ...own];
const byId = new Map();
for (const { id, file } of sources) byId.set(id, [...(byId.get(id) ?? []), file]);
const clashes = [...byId].filter(([, files]) => files.length > 1);
if (clashes.length) {
  for (const [id, files] of clashes) console.error(`Two photos would both be ${id}: ${files.join(', ')}. Rename one.`);
  process.exit(1);
}

const todo = sources.filter(({ id, file }) => {
  const out = join(OUT, `${id}.jpg`), thumb = join(THUMBS, `${id}.jpg`);
  if (!existsSync(out) || !existsSync(thumb)) return true;
  // An original edited since it was built (re-cropped, retouched) is built again
  const from = statSync(join(SRC, file)).mtimeMs;
  if (from > statSync(out).mtimeMs || from > statSync(thumb).mtimeMs) return true;
  // …and a thumbnail from before thumbnails were header-shaped
  return thumbStale(thumb);
});
let done = 0;
/* Thumbnails are header strips (THUMB_W × THUMB_H, 3:1), cropped from the top like the page does */
function thumbStale(thumb) {
  // JPEG SOF0/SOF2 marker: height then width
  const b = readFileSync(thumb);
  for (let i = 2; i < b.length - 9; ) {
    if (b[i] !== 0xff) return true;
    const m = b[i + 1];
    if (m === 0xc0 || m === 0xc2) return b.readUInt16BE(i + 5) !== THUMB_H || b.readUInt16BE(i + 7) !== THUMB_W;
    i += 2 + b.readUInt16BE(i + 2);
  }
  return true;
}
async function worker() {
  for (let next = todo.pop(); next; next = todo.pop()) {
    const { id } = next;
    const from = join(SRC, next.file);
    await run('magick', [from, '-auto-orient', '-resize', '2400x2400>', '-strip', '-interlace', 'JPEG', '-quality', '76', join(OUT, `${id}.jpg`)]);
    await run('magick', [from, '-auto-orient', '-resize', `${THUMB_W}x${THUMB_H}^`, '-gravity', 'north', '-extent', `${THUMB_W}x${THUMB_H}`, '-strip', '-quality', '72', join(THUMBS, `${id}.jpg`)]);
    done += 1;
  }
}
await Promise.all(Array.from({ length: Math.max(2, cpus().length - 2) }, worker));

let dropped = 0;
for (const f of readdirSync(OUT).filter(f => f.endsWith('.jpg'))) {
  const id = f.slice(0, -4);
  if (!(OWN.test(id) ? removed.has(id) : ID.test(id) && isRemoved(id))) continue;
  rmSync(join(OUT, f));
  rmSync(join(THUMBS, f), { force: true });
  dropped += 1;
}

const ids = readdirSync(OUT)
  .filter(f => f.endsWith('.jpg'))
  .map(f => f.slice(0, -4))
  .filter(id => (OWN.test(id) || ID.test(id)) && existsSync(join(THUMBS, `${id}.jpg`)))
  .sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }));
// Pinned to the top of the picker, in the order listed (scripts/wallpapers-first.txt); the rest A–Z
const firstFile = join(root, 'scripts/wallpapers-first.txt');
const first = existsSync(firstFile)
  ? readFileSync(firstFile, 'utf8').split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'))
  : [];
// …and some sent to the very end, in the order listed (scripts/wallpapers-last.txt)
const lastFile = join(root, 'scripts/wallpapers-last.txt');
const last = existsSync(lastFile)
  ? readFileSync(lastFile, 'utf8').split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'))
  : [];
const rank = id => {
  const i = first.indexOf(id);
  if (i !== -1) return i;
  const j = last.indexOf(id);
  return j === -1 ? first.length : first.length + 1 + j;
};
ids.sort((a, b) => rank(a) - rank(b));

/* A short hash of the built photo, added to its address (?v=…): a browser holding an older copy —
   kept up to a week, and by the service worker — loads the new one once a photo is re-cropped */
const version = id => {
  const file = join(OUT, `${id}.jpg`);
  return existsSync(file) ? createHash('sha256').update(readFileSync(file)).digest('hex').slice(0, 8) : '';
};
const rows = ids.map(id => {
  const v = version(id);
  const vField = v ? `, v: '${v}'` : '';
  if (OWN.test(id)) return `  { id: '${id}'${vField} },`;
  const by = known.get(id) ?? credits.get(id) ?? fromFileName(id);
  return `  { id: '${id}', by: '${by.replace(/'/g, "\\'")}', url: 'https://unsplash.com/photos/${id.match(ID)[2]}'${vField} },`;
});
const block = /export const WALLPAPERS: Wallpaper\[\] = \[[\s\S]*?\n\];/;
if (!block.test(source)) throw new Error('WALLPAPERS list not found in wallpapers.ts');
writeFileSync(LIST, source.replace(block, () => `export const WALLPAPERS: Wallpaper[] = [\n${rows.join('\n')}\n];`));

console.log(`${done} resized, ${dropped} removed, ${ids.length} wallpapers in the list`);
