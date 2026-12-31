// Wipes vendor/ and copies exactly the files named by the import map in index.html
// from node_modules, plus each dependency's license/notice files.
// Usage: npm run vendor (write) | node scripts/vendor.mjs --check (verify sync).
import { readFileSync, existsSync, readdirSync, rmSync, mkdirSync, writeFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const check = process.argv.includes('--check');
const vendorDir = path.join(root, 'vendor');

const html = readFileSync(path.join(root, 'index.html'), 'utf8');
const mapMatch = html.match(/<script type="importmap">([\s\S]*?)<\/script>/);
if (!mapMatch) throw new Error('Missing <script type="importmap"> in index.html');
const imports = JSON.parse(mapMatch[1]).imports || {};

// Expected vendor tree: rel path -> absolute source file.
const expected = new Map();
for (const [spec, url] of Object.entries(imports)) {
  if (!url.startsWith('./vendor/')) throw new Error(`Import map entry ${spec} must point into ./vendor/`);
  const rel = url.slice(2);
  const src = path.join(root, 'node_modules', rel.slice('vendor/'.length));
  if (!existsSync(src)) throw new Error(`Import map entry ${spec} -> missing node_modules/${rel.slice('vendor/'.length)}; run npm install first.`);
  expected.set(rel, src);
}
const deps = Object.keys(JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).dependencies || {}).sort();
for (const pkg of deps) {
  const dir = path.join(root, 'node_modules', pkg);
  for (const f of readdirSync(dir)) {
    if (/^(licen[cs]e|copying|notice)(\.|$)/i.test(f) && statSync(path.join(dir, f)).isFile()) {
      expected.set(`vendor/${pkg}/${f}`, path.join(dir, f));
    }
  }
}

function walk(dir, base = dir) {
  return readdirSync(dir).flatMap(f => {
    const p = path.join(dir, f);
    return statSync(p).isDirectory() ? walk(p, base) : [path.relative(base, p).split(path.sep).join('/')];
  }).sort();
}

// Drop sourceMappingURL comments: we don't vendor .map files (they'd point at unvendored src/).
const transform = (rel, buf) => rel.endsWith('.js')
  ? buf.toString('utf8').replace(/\n?\/\/# sourceMappingURL=\S+\s*$/, '\n')
  : null;

if (check) {
  const problems = [];
  const actual = existsSync(vendorDir) ? walk(vendorDir) : [];
  for (const [rel, src] of expected) {
    const p = path.join(root, rel);
    const raw = readFileSync(src);
    const want = transform(rel, raw) ?? raw;
    if (!existsSync(p)) problems.push(`missing ${rel}`);
    else {
      const have = readFileSync(p);
      if (transform(rel, raw) != null ? have.toString('utf8') !== want : !have.equals(want)) problems.push(`out of date ${rel}`);
    }
  }
  for (const rel of actual) if (!expected.has('vendor/' + rel)) problems.push(`stale vendor/${rel}`);
  if (problems.length) throw new Error(`Vendor out of sync; run npm run vendor:\n  ${problems.join('\n  ')}`);
  console.log(`vendor up to date (${expected.size} files)`);
} else {
  rmSync(vendorDir, { recursive: true, force: true });
  for (const [rel, src] of expected) {
    const dest = path.join(root, rel);
    const raw = readFileSync(src);
    mkdirSync(path.dirname(dest), { recursive: true });
    const transformed = transform(rel, raw);
    writeFileSync(dest, transformed ?? raw);
  }
  console.log(`copied ${expected.size} files (import map entries + licenses) into vendor/`);
}
