// Local QA only. Node 22.17+ and parse5. No network calls or changes to the site.
import assert from 'node:assert/strict';
import { globSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Script } from 'node:vm';
import { parse } from 'parse5';

const root = new URL('../', import.meta.url);
const pages = new Map();
const links = [];
let scripts = 0;
function checkScript(source, filename) {
  new Script(source, { filename });
  assert.doesNotMatch(source, /\b(?:fetch|XMLHttpRequest|sendBeacon|WebSocket|EventSource|gtag|fbq|dataLayer)\b/, filename);
  scripts++;
}
function checkCss(source, filename) {
  assert.doesNotMatch(source, /@import|url\(\s*['"]?(?:https?:)?\/\//i, filename);
}
for (const path of globSync(['*.html', '*/*.html', '*/demo/*.html'], { cwd: fileURLToPath(root) })) {
  const ids = new Set();
  const refs = [];
  let headings = 0;
  const errors = [];
  const document = parse(readFileSync(new URL(path, root), 'utf8'), {
    sourceCodeLocationInfo: true,
    onParseError: e => errors.push([e.code, e.startLine, e.startCol])
  });
  assert.deepEqual(errors, [], path);
  pages.set(path, ids);
  function visit(node) {
    const tag = node.tagName;
    const attrs = Object.fromEntries((node.attrs || []).map(a => [a.name, a.value]));
    if (attrs.id) {
      assert(!ids.has(attrs.id), path + ' duplicate ID ' + attrs.id);
      ids.add(attrs.id);
    }
    if (tag === 'h1') headings++;
    if (tag === 'img') assert('alt' in attrs, path);
    if (tag === 'html') assert(attrs.lang, path);
    if (tag === 'script' && !attrs.src) checkScript(node.childNodes[0].value, path);
    if (tag === 'style') checkCss(node.childNodes[0].value, path);
    for (const key of ['for', 'aria-labelledby', 'aria-describedby', 'aria-controls']) {
      if (attrs[key]) refs.push(...attrs[key].split(/\s+/));
    }
    for (const attr of ['href','src','poster','action']) {
      const value = attrs[attr];
      if (!value || value.startsWith('data:')) continue;
      const url = new URL(value, 'https://docs.ursacorp.org/' + path);
      if (url.origin !== 'https://docs.ursacorp.org') {
        assert(tag === 'a' && ['mailto:', 'https:'].includes(url.protocol), path + ' external resource ' + value);
        continue;
      }
      const target = decodeURIComponent(url.pathname.slice(1)) + (url.pathname.endsWith('/') ? 'index.html' : '');
      links.push({ path, target, hash: decodeURIComponent(url.hash.slice(1)) });
    }
    node.childNodes?.forEach(visit);
    if (node.content) visit(node.content);
  }
  visit(document);
  assert.equal(headings, 1, path);
  for (const ref of refs) assert(ids.has(ref), path + ' missing ID ' + ref);
}
for (const { path, target, hash } of links) {
  assert(statSync(new URL(target, root)).isFile(), path + ' missing ' + target);
  if (hash) assert(pages.get(target)?.has(hash), path + ' missing ' + target + '#' + hash);
}
for (const target of new Set(links.map(link => link.target))) {
  if (target.endsWith('.js')) checkScript(readFileSync(new URL(target, root), 'utf8'), target);
  if (target.endsWith('.css')) checkCss(readFileSync(new URL(target, root), 'utf8'), target);
}
console.log('PASS · %d HTML5 pages · %d internal references · %d browser scripts · no external resources or tracking APIs', pages.size, links.length, scripts);
