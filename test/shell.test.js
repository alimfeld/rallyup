import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync, readdirSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const read = p => readFileSync(new URL(p, root), 'utf8');

test('service worker precaches every app file and vendored module', () => {
  const sw = read('sw.js');
  const block = sw.match(/const ASSETS = \[([\s\S]*?)\];/);
  assert.ok(block, 'ASSETS list in sw.js');
  const cached = new Set([...block[1].matchAll(/'([^']+)'/g)].map(m => m[1]));
  const expected = [
    './',
    './index.html',
    './manifest.webmanifest',
    ...readdirSync(new URL('src/', root)).filter(f => !f.endsWith('.d.ts')).map(f => `./src/${f}`),
  ];
  const html = read('index.html');
  const imports = JSON.parse(html.match(/<script type="importmap">([\s\S]*?)<\/script>/)[1]).imports;
  for (const [spec, url] of Object.entries(imports)) {
    assert.match(spec, /^[a-z@][\w./-]*$/);
    expected.push(url);
  }
  for (const file of expected) assert.ok(cached.has(file), `sw.js ASSETS is missing ${file}`);
});
