// Offline QA only. Node 22.17+, parse5 and saxes. Nothing on the site runs here.
import assert from 'node:assert/strict';
import { globSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Script } from 'node:vm';
import { parse } from 'parse5';
import { SaxesParser } from 'saxes';

const root = new URL('../', import.meta.url);
const origin = 'https://docs.ursacorp.org';
const read = path => readFileSync(new URL(path, root), 'utf8');
const canonical = path => origin + '/' + path.replace(/(^|\/)index\.html$/, '$1');
const files = new Set(globSync('**/*.{html,css,js}', {
  cwd: fileURLToPath(root), exclude: ['node_modules/**']
}));
const prices = new Map([
  ['worklog-pivot/index.html', 0.32],
  ['epic-lens/index.html', 0.09],
  ['sprint-countdown/index.html', 0.19],
  ['issue-aging-chart/index.html', 0],
  // No published offers for these apps.
  ['due-date-history/index.html', null],
  ['stale-page-audit/index.html', null]
]);
// These upstream HTML bundles render their headings and dialog labels in JS.
const previews = new Set(['due-date-history/demo/index.html', 'stale-page-audit/demo/index.html']);
const pages = new Map();
const links = [];
let scripts = 0;
let schemas = 0;

function checkScript(source, path) {
  new Script(source, { filename: path });
  // SVG namespace and fictional CSV link base in the standalone previews.
  if (previews.has(path)) source = source.replaceAll('"http://www.w3.org/2000/svg"', '""')
    .replaceAll('"https://demo.example/wiki"', '""');
  // The demos need no network, dynamic imports, third-party scripts or tracking.
  const network = /\b(?:fetch|XMLHttpRequest|sendBeacon|WebSocket|WebTransport|EventSource|RTCPeerConnection|importScripts|serviceWorker|gtag|fbq|dataLayer|analytics|mixpanel|_paq|cookie)\b|\b(?:ga|import)\s*\(|https?:\/\/|["'\x60]\/\//i;
  assert(!network.test(source), path + ' network or tracking code');
  scripts++;
}

function reference(path, value, navigation = false) {
  const url = new URL(value, origin + '/' + path);
  if (url.origin !== origin) {
    assert(navigation && ['mailto:', 'https:'].includes(url.protocol), path + ' external resource ' + value.slice(0, 120));
    return;
  }
  assert.equal(url.protocol, 'https:', path);
  const target = decodeURIComponent(url.pathname.slice(1)) + (url.pathname.endsWith('/') ? 'index.html' : '');
  assert(!target.split('/').includes('..'), path + ' invalid target');
  links.push({ path, target, hash: decodeURIComponent(url.hash.slice(1)), navigation });
}

function checkCss(source, path) {
  assert.doesNotMatch(source, /@import|(?:image-set|image)\s*\(/i, path);
  for (const [, value] of source.matchAll(/url\(\s*([^)]*)\)/gi)) {
    if (previews.has(path) && /^data:font\/woff2;base64,[A-Za-z0-9+/]+=*$/.test(value)) continue;
    reference(path, value.trim().replace(/^['"]|['"]$/g, ''));
  }
}

function checkSchema(source, path) {
  const data = JSON.parse(source);
  assert.equal(data['@context'], 'https://schema.org', path);
  assert(data['@type'] && data.name, path + ' missing structured data type or name');
  schemas++;
  if (data['@type'] !== 'SoftwareApplication') return false;
  assert(prices.has(path), path + ' unexpected software listing');
  assert.equal(data.url, canonical(path), path);
  const rate = prices.get(path);
  if (rate === null) {
    assert.equal(data.offers, undefined, path);
    assert.equal(data.image, canonical(path) + 'icon-144.png', path);
    return true;
  }
  assert.deepEqual(data.offers.map(offer => offer.price), rate ? [0, rate] : [0], path);
  for (const offer of data.offers) {
    assert.equal(offer['@type'], 'Offer', path);
    assert.equal(offer.priceCurrency, 'USD', path);
  }
  if (rate) {
    const [free, paid] = data.offers;
    assert.equal(free.eligibleQuantity.maxValue, 10, path);
    assert.equal(paid.eligibleQuantity.minValue, 11, path);
    assert.equal(paid.priceSpecification.price, rate, path);
    assert.equal(paid.priceSpecification.billingDuration, 'P1M', path);
  }
  return true;
}

function checkPage(path) {
  const ids = new Set();
  const refs = [];
  const errors = [];
  const metadata = new Map();
  let headings = 0;
  let apps = 0;
  const html = read(path);
  assert(!/Forge migration|Connect (?:to|→) Forge|migration%20assessment|single-module forge pilot/i.test(html),
    path + ' retired service offer');
  if (path === 'forge-migration/index.html') {
    assert(!/\$\d|fixed[- ](?:price|scope)|consulting/i.test(html), path + ' service pitch');
  }
  const document = parse(html, {
    sourceCodeLocationInfo: true,
    onParseError: e => errors.push([e.code, e.startLine, e.startCol])
  });
  assert.deepEqual(errors, [], path);
  pages.set(path, ids);

  function record(key, value) {
    assert(value?.trim() && !metadata.has(key), path + ' empty or duplicate ' + key);
    metadata.set(key, value);
  }

  function visit(node) {
    const tag = node.tagName;
    const attrs = Object.fromEntries((node.attrs || []).map(a => [a.name, a.value]));
    const content = () => node.childNodes.map(child => child.value).join('');
    if (attrs.id) {
      assert(!ids.has(attrs.id), path + ' duplicate ID ' + attrs.id);
      ids.add(attrs.id);
    }
    if (tag === 'h1') headings++;
    if (tag === 'img') assert('alt' in attrs, path);
    if (tag === 'html') assert(attrs.lang, path);
    if (node.parentNode?.tagName === 'head') {
      if (tag === 'title') record('title', content());
      if (tag === 'link' && attrs.rel === 'canonical') record('canonical', attrs.href);
      if (tag === 'meta' && attrs.name === 'description') record('description', attrs.content);
      if (tag === 'meta' && attrs.property?.startsWith('og:')) record(attrs.property, attrs.content);
    }
    if (tag === 'script') {
      if (attrs.type === 'application/ld+json') {
        assert(!('src' in attrs), path);
        if (checkSchema(content(), path)) apps++;
      } else if ('src' in attrs) {
        assert(attrs.src && new URL(attrs.src, origin + '/' + path).pathname.endsWith('.js'), path);
      } else checkScript(content(), path);
    }
    if (tag === 'style') checkCss(content(), path);
    for (const key of ['for', 'aria-labelledby', 'aria-describedby', 'aria-controls']) {
      if (attrs[key]) refs.push(...attrs[key].split(/\s+/));
    }
    // Disallow indirect resource loads. Only explicit user navigation may leave the site.
    assert(!['base', 'iframe', 'object', 'embed'].includes(tag) && !/^refresh$/i.test(attrs['http-equiv']), path);
    for (const [key, value] of Object.entries(attrs)) {
      assert(!/^on|^(?:srcset|imagesrcset|ping|srcdoc|attributionsrc)$/i.test(key), path + ' unsupported ' + key);
      if (path === 'forge-migration/index.html' && /^mailto:/i.test(value)) {
        assert.equal(value, 'mailto:support@ursacorp.org', path);
      }
      if (key === 'style' || /url\(/i.test(value)) checkCss(value, path);
      if (!['href', 'src', 'poster', 'action', 'formaction', 'background'].includes(key)) continue;
      if (tag === 'link' && attrs.rel === 'icon' && value === 'data:,') continue;
      if (tag === 'img' && key === 'src' && value.startsWith('data:image/png;base64,')) continue;
      if (tag === 'a' && key === 'href' && 'download' in attrs && value.startsWith('data:text/csv;')) continue;
      reference(path, value, tag === 'a' && key === 'href');
    }
    node.childNodes?.forEach(visit);
    if (node.content) visit(node.content);
  }
  visit(document);
  assert.equal(apps, Number(prices.has(path)), path + ' SoftwareApplication count');
  if (previews.has(path)) {
    // Preserve the original demo files. Their parent guides carry the site metadata.
    assert(metadata.has('title') && ids.has('app'), path);
    assert.equal(html.match(/<h1>/g)?.length, 1, path);
    for (const ref of refs) assert(ids.has(ref) || html.includes('<h2 id="' + ref + '">'), path);
    return;
  }
  assert.equal(headings, 1, path);
  for (const ref of refs) assert(ids.has(ref), path + ' missing ID ' + ref);
  for (const key of ['canonical', 'og:url']) assert.equal(metadata.get(key), canonical(path), path + ' ' + key);
  for (const key of ['title', 'description']) {
    assert(metadata.has(key), path + ' missing ' + key);
    assert.equal(metadata.get('og:' + key), metadata.get(key), path + ' og:' + key);
  }
  assert(['website', 'article'].includes(metadata.get('og:type')), path + ' og:type');
}

function checkDiscovery() {
  const robots = read('robots.txt').trim().split(/\r?\n/).filter(Boolean);
  assert.deepEqual(robots, ['User-agent: *', 'Allow: /', 'Sitemap: ' + origin + '/sitemap.xml']);
  const sitemap = new SaxesParser({ xmlns: true });
  const locations = [];
  const stack = [];
  let location;
  sitemap.on('opentag', tag => {
    assert.equal(tag.uri, 'http://www.sitemaps.org/schemas/sitemap/0.9');
    assert.equal(tag.local, ['urlset', 'url', 'loc'][stack.length], 'sitemap.xml structure');
    if (tag.local === 'url') location = undefined;
    if (tag.local === 'loc') {
      assert.equal(location, undefined, 'duplicate loc');
      location = '';
    }
    stack.push(tag.local);
  });
  sitemap.on('text', text => {
    if (stack.at(-1) === 'loc') location += text;
    else assert(!text.trim(), 'unexpected text in sitemap.xml');
  });
  sitemap.on('closetag', tag => {
    if (tag.local === 'url') {
      assert(location, 'missing sitemap location');
      locations.push(location);
    }
    stack.pop();
  });
  sitemap.write(read('sitemap.xml')).close();
  assert.deepEqual(locations.sort(), [...pages.keys()].map(canonical).sort(), 'sitemap.xml coverage');
  return locations.length;
}

for (const path of files) {
  if (path.endsWith('.html')) checkPage(path);
  if (path.endsWith('.js')) checkScript(read(path), path);
  if (path.endsWith('.css')) checkCss(read(path), path);
}
for (const path of prices.keys()) assert(pages.has(path), 'missing ' + path);
for (const { path, target, hash } of links) {
  if (/\.(?:html|css|js)$/i.test(target)) assert(files.has(target), path + ' missing ' + target);
  assert(statSync(new URL(target, root), { throwIfNoEntry: false })?.isFile(), path + ' missing ' + target);
  if (hash) assert(pages.get(target)?.has(hash), path + ' missing ' + target + '#' + hash);
}
// A canonical link or sitemap entry alone does not make a page reachable from the homepage.
const reachable = new Set(['index.html']);
for (const page of reachable) {
  for (const { path, target, navigation } of links) {
    if (navigation && path === page && pages.has(target)) reachable.add(target);
  }
}
assert.deepEqual(reachable, new Set(pages.keys()), 'unlinked pages');
const locations = checkDiscovery();
console.log('PASS · %d HTML5 pages · %d internal references · %d scripts · %d JSON-LD blocks', pages.size, links.length, scripts, schemas);
console.log('PASS · robots.txt · %d sitemap URLs · site metadata (%d standalone previews excluded) · no external resources or tracking APIs detected', locations, previews.size);
