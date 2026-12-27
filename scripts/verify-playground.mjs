// Run with Node 22.17+ and local Chromium. No npm packages or network services.
// Use --browser-only in this repository without the production source checkout.
// Optional overrides: PIVOT_LIB (the Forge src/lib directory), CHROMIUM_PATH,
// PLAYGROUND_QA (destination PNG). Browser and download scratch files stay here.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, globSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import demo from '../worklog-pivot/demo/playground.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const lib = process.env.PIVOT_LIB ||
  resolve(root, '../iOS/research/products/forge/worklog-pivot/static/pivot/src/lib');
const browserOnly = process.argv.includes('--browser-only');
const output = process.env.PLAYGROUND_QA || (browserOnly ? null :
  join(homedir(), '.gemini/antigravity/brain/e7fc16d9-1bb3-4eb6-920f-d0004ce64e57/w2_worklog_playground_qa.png'));
const [billing, csv, productionPivot] = browserOnly ? [] : await Promise.all(
  ['billing.js', 'csv.js', 'pivot.js'].map(file => import(pathToFileURL(join(lib, file))))
);

const start = '2026-06-01', change = '2026-06-15';
const rule = (rate, scope = 'default', key = '', effectiveFrom = start) => ({ rate, scope, key, effectiveFrom });
const work = (id, options = {}) => ({
  worklogId: String(id), authorId: 'mc', authorName: 'Maya Chen', projectKey: 'ACME',
  localDate: change, seconds: 3600, ...options
});
const invoice = 'worklog_id,billed_amount,currency\r\n';
const scenarios = { original: 0, correction: 6000, discount: -3000 };
let cases = 0;

// Compare the full objects (including per-entry resolution, all raw cents,
// coverage, shadowed rules and excluded rows) and every byte of all exports.
function compare(card, entries = demo.entries, sent = demo.invoiceCsv) {
  if (browserOnly) {
    // Exercise actual downloads against the sample engine, without claiming production parity.
    const rules = card.map(demo.rateRule);
    const report = demo.priceWorklogs(entries, { currency: 'USD', rules });
    return {
      rates: demo.formatRateCardCsv(rules),
      adjustment: demo.adjustmentToCsv(demo.reconcileInvoiceCsv(sent, report)),
      project: demo.pivotToCsv(demo.buildPivot(report, 'project')),
      epic: demo.pivotToCsv(demo.buildPivot(report, 'epic'))
    };
  }
  const rules = card.map(billing.rateRule);
  const ours = card.map(demo.rateRule);
  assert.deepEqual(ours, rules);
  const rateCsv = billing.formatRateCardCsv(rules);
  assert.equal(demo.formatRateCardCsv(ours), rateCsv);
  if (rules.length) assert.deepEqual(billing.parseRateCardCsv(rateCsv), rules);
  const report = billing.priceWorklogs(entries, { currency: 'USD', rules });
  const actual = demo.priceWorklogs(entries, { currency: 'USD', rules: ours });
  assert.deepEqual(actual, report);
  const diff = billing.reconcileInvoiceCsv(sent, report);
  const actualDiff = demo.reconcileInvoiceCsv(sent, actual);
  assert.deepEqual(actualDiff, diff);
  const adjustment = billing.adjustmentToCsv(diff);
  assert.equal(demo.adjustmentToCsv(actualDiff), adjustment);
  const pivots = {};
  for (const columnMode of ['project', 'epic']) {
    const production = productionPivot.buildPivot(report.entries, { columnMode, currency: 'USD' });
    assert.ok(productionPivot.billingReconciles(production, report));
    const pivot = demo.buildPivot(actual, columnMode);
    assert.equal(pivot.total.seconds, production.grandTotalSeconds);
    assert.equal(pivot.total.cents, report.grandTotalCents);
    assert.equal(pivot.total.unpriced, report.unmatchedCount);
    pivots[columnMode] = csv.pivotToCsv(production);
    assert.equal(demo.pivotToCsv(pivot), pivots[columnMode]);
  }
  cases++;
  return { report, diff, rates: rateCsv, adjustment, ...pivots };
}

function parity() {
  for (const [seconds, rate, expected] of [
    [0, 4500, 0], [17, 100, 0], [18, 100, 1], [19, 100, 1],
    [1800, 1, 1], [1800, 10001, 5001], [1800, Number.MAX_SAFE_INTEGER, 4503599627370496]
  ]) {
    assert.equal(demo.billableCents(seconds, rate), billing.billableCents(seconds, rate));
    assert.equal(demo.billableCents(seconds, rate), expected);
  }
  for (const args of [[-1, 1], [1.5, 1], [1, -1], [3601, Number.MAX_SAFE_INTEGER]]) {
    for (const api of [demo, billing]) assert.throws(() => api.billableCents(...args));
  }
  const tiny = compare([rule('1')], [work(1, { seconds: 18 }), work(2, { seconds: 18 })]);
  assert.equal(tiny.report.grandTotalCents, 2);
  for (const [name, delta] of Object.entries(scenarios)) {
    const { diff, report, adjustment } = compare(demo.preset(name));
    assert.equal(diff.comparedCount, 11);
    assert.equal(diff.excludedCount, 2);
    assert.equal(diff.deltaCents, delta);
    assert.equal(diff.wasCents, 373500);
    assert.equal(diff.shouldCents, diff.wasCents + delta);
    assert.equal(report.grandTotalCents, diff.shouldCents + 6375);
    assert.ok(adjustment.includes('4112,Report only,USD,,63.75,\r\n4098,Invoice only,USD,190.00,,\r\n'));
    if (delta < 0) assert.ok(adjustment.endsWith(',-30.00\r\n'));
  }
  const card = [
    rule('130.01', 'author+project', ' Maya Chen | acme ', change),
    rule('85', 'default', '', '2026-06-13'), rule('95', 'project', 'acme', '2026-06-12'),
    rule('120', 'author', 'mc', '2026-06-11')
  ];
  const other = { authorName: 'Sam', authorId: 's' };
  const boundary = [
    work(1, { localDate: '2026-06-14' }), work(2), work(3, { localDate: '2026-06-16' }),
    work(4, { projectKey: 'NOVA' }), work(5, other), work(6, { ...other, projectKey: 'NOVA' }),
    work(7, { localDate: '2026-06-31' }), work(8, { localDate: undefined }),
    work(9, { authorName: null, authorId: null, projectKey: null })
  ];
  const result = compare(card, boundary);
  assert.deepEqual(result.report.entries.map(e => e.billableCents),
    [12000, 13001, 13001, 12000, 9500, 8500, null, null, 8500]);
  const tie = compare([rule(1, 'author', 'mc'), rule(2, 'author', 'Maya Chen'),
    rule(3, 'author', 'Maya Chen', change), rule(4, 'author', 'Maya Chen', change)], boundary);
  assert.deepEqual(tie.report.entries.slice(0, 2).map(e => e.billableCents), [100, 400]);
  assert.equal(tie.report.duplicateRuleCount, 1);

  const gaps = [work(1, { localDate: '2026-06-14' }), work(2), work(3), work(4)];
  const raw = '\uFEFFworklog_id,billable_amount,comment\r\n2,,"a, b\n""quoted"""\r\n1,19,x\r\n@old,8,y\r\n3,10,z\r\n';
  const partial = compare([rule(0, 'default', '', change)], gaps, raw);
  assert.deepEqual(partial.diff.rows.map(row => row.status),
    ['No rate', 'No previous amount', 'Compared', 'Report only', 'Invoice only']);
  assert.equal(partial.diff.deltaCents, -1000);
  assert.equal(partial.diff.wasCents, 1000);
  assert.equal(partial.diff.shouldCents, 0);
  assert.ok(partial.adjustment.includes("'@old,Invoice only,USD,8.00,,"));
  const empty = compare([], gaps, raw);
  assert.equal(empty.report.grandTotalCents, null);
  assert.equal(empty.diff.comparedCount, 0);
  for (const field of ['wasCents', 'shouldCents', 'deltaCents']) assert.equal(empty.diff[field], null);
  assert.ok(empty.diff.rows.every(row => row.delta === null));
  assert.equal(compare([rule(90)], [work(7)], invoice + '8,88,USD').diff.deltaCents, null);

  const attacks = ['=2+3', '+23', '-A1', '@bad', "'=SUM(1)", 'Zoë, "B"\nLee'];
  const dangerous = compare(attacks.map(key => rule(5, 'author', key)), [
    work('=bad', { authorName: '=2+3', projectKey: '+TASK', epicKey: '@epic', epicSummary: 'A, "B"\nC' })
  ], invoice + '=bad,15,USD');
  assert.ok(dangerous.rates.includes("'=2+3") && dangerous.rates.includes("''=SUM(1)"));
  assert.ok(dangerous.project.includes("'+TASK") && dangerous.epic.includes("'@epic"));
  assert.ok(dangerous.adjustment.includes("'=bad,Compared,USD,15.00,5.00,-10.00"));
  const fields = [attacks, ['\t=cmd', '\r=cmd', ' leading', 'trailing ', '-42.05', null]];
  assert.equal(demo.toCsv(fields), csv.toCsv(fields));

  for (const api of [demo, billing]) {
    for (const bad of [rule('1.234'), rule('-1'), rule(''), rule('1e2'), rule('90071992547409.92'),
      rule('10', 'default', '', '2026-02-29'), rule(10, 'author+project', '|acme')]) {
      assert.throws(() => api.rateRule(bad));
    }
    for (const bad of ['1,,USD', ',1,USD', '1,5,EUR', '1,2,USD\n1,3,USD', '1,"3,USD', '1,5', '1,=3,USD']) {
      assert.throws(() => api.reconcileInvoiceCsv(invoice + bad, partial.report));
    }
    assert.throws(() => api.reconcileInvoiceCsv(raw, { ...partial.report, entries: [work(1), work(1)] }));
  }
  // Sweep all scope combinations and both sides of every day in the window.
  for (let mask = 0; mask < 16; mask++) {
    for (let day = 7; day <= 22; day++) {
      const dynamic = card.filter((_, i) => mask & (1 << i)).map((r, i) => ({
        ...r, effectiveFrom: '2026-06-' + String(day).padStart(2, '0'),
        rate: (73 + day + i) + '.' + String(3 * day + i).padStart(2, '0')
      }));
      compare(dynamic);
    }
  }
  console.log('PASS · ' + cases + ' production comparisons, including all three CSV formats');
}

if (browserOnly) console.log('SKIP · production library comparisons (--browser-only)');
else parity();

// Serve only public demo assets, on an ephemeral loopback port.
const pagePath = '/worklog-pivot/demo/';
const files = new Map([
  ['/style.css', 'text/css'],
  [pagePath + 'index.html', 'text/html'],
  [pagePath + 'walkthrough.html', 'text/html'],
  [pagePath + 'playground.css', 'text/css'],
  [pagePath + 'playground.js', 'text/javascript']
]);
const server = createServer(async (request, response) => {
  const path = request.url === pagePath ? pagePath + 'index.html' : request.url;
  if (!files.has(path)) return response.writeHead(404).end();
  try {
    const data = await readFile(join(root, path));
    response.writeHead(200, { 'Content-Type': files.get(path) + '; charset=utf-8', 'Cache-Control': 'no-store' }).end(data);
  } catch {
    response.writeHead(500).end();
  }
});

function chromiumPath() {
  const cached = globSync('chromium_headless_shell-*/chrome-headless-shell-*/chrome-headless-shell', {
    cwd: join(homedir(), 'Library/Caches/ms-playwright')
  }).sort().reverse();
  const binary = [
    process.env.CHROMIUM_PATH, ...cached.map(path => join(homedir(), 'Library/Caches/ms-playwright', path)),
    '/Applications/Chromium.app/Contents/MacOS/Chromium', '/usr/bin/chromium', '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome'
  ].find(path => path && existsSync(path));
  assert.ok(binary, 'Set CHROMIUM_PATH to a Chromium executable.');
  return binary;
}

// Chromium DevTools Protocol over an anonymous pipe, with no debugger port.
function launch(directory) {
  const chrome = spawn(chromiumPath(), [
    '--headless', '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
    '--disable-component-update', '--disable-sync', '--disable-gpu', '--remote-debugging-pipe',
    '--use-mock-keychain', '--password-store=basic',
    '--user-data-dir=' + join(directory, 'profile'), '--disable-breakpad', '--disable-crash-reporter', 'about:blank'
  ], {
    stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'],
    env: { HOME: directory, TMPDIR: directory, PATH: process.env.PATH, LANG: 'en_US.UTF-8' }
  });
  const pending = new Map(), errors = [], downloads = [];
  let serial = 0, data = '', stderr = '';
  chrome.stderr.on('data', chunk => { stderr += chunk; });
  const exit = once(chrome, 'exit');
  function fail(error) {
    for (const request of pending.values()) request.reject(error);
    pending.clear();
  }
  chrome.on('exit', code => fail(new Error('Chromium exited (' + code + ') ' + stderr)));
  chrome.stdio[3].on('error', fail);
  chrome.stdio[4].setEncoding('utf8');
  chrome.stdio[4].on('data', chunk => {
    data += chunk;
    let end;
    while ((end = data.indexOf('\0')) !== -1) {
      const message = JSON.parse(data.slice(0, end));
      data = data.slice(end + 1);
      const { id, result, error, method, params } = message;
      if (pending.has(id)) {
        const request = pending.get(id);
        pending.delete(id);
        if (error) request.reject(new Error(error.message));
        else request.resolve(result);
      } else if (method === 'Runtime.exceptionThrown') {
        errors.push(params.exceptionDetails.exception?.description || params.exceptionDetails.text);
      } else if (method === 'Runtime.consoleAPICalled' && ['error', 'assert'].includes(params.type)) {
        errors.push(params.args.map(arg => arg.description ?? arg.value).join(' '));
      } else if (method === 'Log.entryAdded' && params.entry.level === 'error') {
        errors.push(params.entry.text + ' ' + (params.entry.url ?? ''));
      } else if (method === 'Browser.downloadProgress' && params.state === 'completed') {
        downloads.push(params.guid);
      } else if (method === 'Network.requestWillBeSent' && /^https?:/.test(params.request.url)
        && !params.request.url.startsWith('http://127.0.0.1:')) {
        errors.push('External request ' + params.request.url);
      }
    }
  });
  async function send(method, params = {}, sessionId) {
    if (chrome.exitCode !== null) throw new Error(stderr);
    const id = ++serial;
    const timer = setTimeout(() => pending.get(id)?.reject(new Error('Timed out: ' + method + ' ' + stderr)), 12000);
    try {
      return await new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        chrome.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0');
      });
    } finally {
      clearTimeout(timer);
      pending.delete(id);
    }
  }
  async function close() {
    if (chrome.exitCode !== null || chrome.signalCode !== null) return;
    const timer = setTimeout(() => chrome.kill('SIGKILL'), 3000);
    try {
      await send('Browser.close').catch(() => {});
      await exit;
    } finally { clearTimeout(timer); }
  }
  return { send, errors, downloads, close };
}

async function until(predicate, label) {
  const deadline = Date.now() + 6000;
  do {
    if (await predicate()) return;
    await delay(40);
  } while (Date.now() < deadline);
  throw new Error('Timed out waiting for ' + label);
}

async function verifyViewport(browser, directory, width, height) {
  const mobile = width < 600;
  const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: true });
  const send = (method, params) => browser.send(method, params, sessionId);
  const evaluate = async (fn, ...args) => {
    const expression = '(' + fn + ')(...' + JSON.stringify(args) + ')';
    const { result, exceptionDetails } = await send('Runtime.evaluate', {
      expression, returnByValue: true, awaitPromise: true, userGesture: true
    });
    assert.ok(!exceptionDetails, exceptionDetails?.exception?.description || exceptionDetails?.text);
    return result.value;
  };
  const value = selector => evaluate(s => document.querySelector(s).textContent, selector);
  async function click(selector) {
    const point = await evaluate(s => {
      const el = document.querySelector(s);
      if (!el || el.disabled) throw new Error('Unavailable ' + s);
      el.scrollIntoView({ block: 'center', behavior: 'instant' });
      const rect = el.getBoundingClientRect();
      if (!rect.width || !rect.height) throw new Error('Invisible ' + s);
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    }, selector);
    if (mobile) {
      await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
      await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))));
    } else {
      for (const type of ['mousePressed', 'mouseReleased']) {
        await send('Input.dispatchMouseEvent', { ...point, type, button: 'left', clickCount: 1 });
      }
    }
  }
  async function edit(selector, text) {
    await evaluate(s => {
      const input = document.querySelector(s);
      input.scrollIntoView({ block: 'center' });
      input.focus();
      input.select();
    }, selector);
    await send('Input.insertText', { text });
  }
  async function choose(selector, option) {
    await evaluate((s, key) => {
      const select = document.querySelector(s);
      select.value = key;
      if (select.value !== key) throw new Error('Option missing: ' + key);
      for (const name of ['input', 'change']) select.dispatchEvent(new Event(name, { bubbles: true }));
    }, selector, option);
  }
  async function download(kind, filename, expected) {
    const previous = browser.downloads.length;
    await click('[data-csv="' + kind + '"]');
    await until(() => browser.downloads.length > previous, kind + ' CSV');
    const file = join(directory, filename + '_ACME-NOVA_2026-06-08_2026-06-21_USD.csv');
    assert.deepEqual(await readFile(file), Buffer.from(expected, 'utf8'));
    await rm(file);
  }

  for (const domain of ['Page', 'Runtime', 'Log', 'Network']) await send(domain + '.enable');
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile });
  await send('Emulation.setTouchEmulationEnabled', { enabled: mobile });
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
  const url = 'http://127.0.0.1:' + server.address().port + pagePath;
  await send('Page.navigate', { url });
  await until(async () => {
    assert.deepEqual(browser.errors, []);
    return evaluate(() => document.readyState === 'complete' && !!document.querySelector('#diff-rows tr'));
  }, 'rendered playground');
  assert.deepEqual(await evaluate(() => [innerWidth, innerHeight, document.documentElement.scrollWidth]), [width, height, width]);
  assert.ok(await evaluate(() => {
    const ids = [...document.querySelectorAll('[id]')].map(node => node.id);
    return new Set(ids).size === ids.length;
  }), 'Every control and icon must have a unique ID');
  assert.equal(await value('#was'), '$3,735.00');
  assert.equal(await value('#should'), '$3,795.00');
  assert.equal(await value('#delta'), '+$60.00');
  assert.equal(await value('#compared'), '11');
  assert.equal(await value('#excluded'), '2');
  assert.equal(await value('#billable'), '$3,858.75');
  assert.equal(await value('#hours'), '37.25');
  assert.equal(await evaluate(() => document.querySelector('.cta').href),
    'https://marketplace.atlassian.com/apps/4267615142/worklog-pivot');
  assert.equal(await value('.install p'), 'Free up to 10 users · Runs on Atlassian · read:jira-work only');
  assert.ok(await evaluate(() => document.querySelector('.cta').getBoundingClientRect().bottom < innerHeight));
  assert.equal(await evaluate(() => document.querySelector('.classic').href), url + 'walkthrough.html');
  assert.equal(await evaluate(() => document.querySelectorAll('#diff-rows tr').length), 13);
  assert.ok(await evaluate(() => [...document.querySelectorAll('#diff-rows tr')].every(row => {
    const prices = [...row.querySelectorAll('.price')].map(cell => cell.getBoundingClientRect());
    return prices.length === 3 && prices.every((cell, i) =>
      cell.width > 0 && cell.top === prices[0].top && (!i || prices[i - 1].right <= cell.left + 0.5));
  })), 'Was, Should be and Delta must align on every row');
  assert.ok(await evaluate(() => [...document.querySelectorAll('#diff-rows .excluded')].every(status =>
    status.closest('tr').lastElementChild.textContent === '—')));
  await evaluate(() => document.fonts.ready.then(() => true));
  const screenshot = (await send('Page.captureScreenshot', { format: 'png' })).data;

  await click('[data-preset=original]');
  assert.equal(await value('#delta'), '$0.00');
  await click('[data-preset=discount]');
  assert.equal(await value('#delta'), '-$30.00');
  const discount = compare(demo.preset('discount'));
  await download('diff', 'adjustment-diff', discount.adjustment);
  await click('[data-preset=correction]');
  assert.equal(await value('#delta'), '+$60.00');
  await click('#show-excluded');
  assert.deepEqual(await evaluate(() => [...document.querySelectorAll('#diff-rows tr')].map(r => r.dataset.id)), ['4112', '4098']);
  await click('#show-all');
  assert.equal(await evaluate(() => document.querySelectorAll('#diff-rows tr').length), 13);
  await click('[data-filter=changed]');
  assert.deepEqual(await evaluate(() => [...document.querySelectorAll('#diff-rows tr')].map(r => r.dataset.id)), ['4107', '4110']);
  await click('[data-filter=all]');
  await edit('[name=rate]', '140.01');
  assert.equal(await value('#delta'), '+$120.07');
  await edit('[name=effectiveFrom]', '2026-06-16');
  assert.equal(await value('#delta'), '+$50.03');
  assert.equal(await value('#billable'), '$3,848.78');
  const updated = demo.preset('correction');
  Object.assign(updated[0], { effectiveFrom: '2026-06-16', rate: '140.01' });
  const custom = compare(updated);
  await download('rates', 'rate-card', custom.rates);
  await download('pivot', 'billable-pivot-by-project', custom.project);
  await choose('#group', 'epic');
  assert.ok((await value('#pivot-rows')).includes('ACME-96'));
  await download('pivot', 'billable-pivot-by-epic', custom.epic);
  await edit('[name=rate]', '1.001');
  assert.equal(await value('#delta'), '—');
  assert.ok(await evaluate(() => [...document.querySelectorAll('[data-csv]')].every(b => b.disabled)));
  await edit('[name=rate]', '130.00');
  await edit('[name=effectiveFrom]', '2026-02-29');
  assert.equal(await value('#delta'), '—');
  assert.ok((await value('#feedback')).includes('YYYY-MM-DD'));
  await click('[data-preset=correction]');
  await click('#add');
  assert.equal(await value('#rule-count'), '5 rules');
  await choose('.rule:last-child [name=scope]', 'project');
  await choose('.rule:last-child [name=key]', 'NOVA');
  await edit('.rule:last-child [name=rate]', '95');
  assert.equal(await value('#delta'), '+$125.00');
  await click('.rule:last-child .remove');
  assert.equal(await value('#delta'), '+$60.00');
  for (let i = 0; i < 4; i++) await click('.rule .remove');
  assert.equal(await value('#delta'), '—');
  assert.equal(await value('#compared'), '0');
  assert.equal(await value('#excluded'), '13');
  assert.equal(await value('#billable'), '—');
  assert.ok(await evaluate(() => [...document.querySelectorAll('#diff-rows tr')].every(row =>
    row.lastElementChild.textContent === '—')));
  await click('[data-preset=correction]');
  assert.equal(await value('#delta'), '+$60.00');
  assert.equal(await evaluate(() => document.documentElement.scrollWidth), width);
  if (!mobile) {
    await click('#reset');
    assert.equal(await evaluate(() => document.querySelector('#group').value), 'project');
    for (const w of [320, 375, 710, 768, 850, 1024, 1081, 1280, width]) {
      await send('Emulation.setDeviceMetricsOverride', { width: w, height, deviceScaleFactor: 1, mobile: false });
      assert.equal(await evaluate(() => document.documentElement.scrollWidth), w, 'Horizontal overflow at ' + w);
    }
    await click('.classic');
    await until(() => evaluate(() => document.readyState === 'complete' && !!document.querySelector('#shot')),
      'classic walkthrough');
    for (let step = 1; step <= 3; step++) {
      if (step > 1) await click('#next');
      assert.ok((await value('#eyebrow')).startsWith(step + ' / 3'));
      await until(() => evaluate(() => document.querySelector('#shot').naturalWidth > 0), 'classic screenshot ' + step);
    }
    console.log('PASS · responsive widths and all three classic walkthrough steps');
  }
  assert.deepEqual(browser.errors, []);
  console.log('PASS · ' + width + '×' + height + ' · controls, exclusions, CTA, four real CSV downloads, 0 console errors');
  await browser.send('Target.closeTarget', { targetId });
  return screenshot;
}

// Composite the two original 2× screenshots at native resolution.
async function proof(browser, desktop, mobile) {
  const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: true });
  async function draw(images) {
    const canvas = document.createElement('canvas');
    canvas.width = 3804;
    canvas.height = 1960;
    const ctx = canvas.getContext('2d');
    ctx.scale(2, 2);
    ctx.fillStyle = '#e3e9f1';
    ctx.fillRect(0, 0, 1902, 980);
    for (const [index, data] of images.entries()) {
      const image = new Image();
      image.src = 'data:image/png;base64,' + data;
      await image.decode();
      const x = index ? 1488 : 24;
      const w = index ? 390 : 1440, h = index ? 844 : 900;
      if (image.width !== 2 * w || image.height !== 2 * h) throw new Error('Unexpected screenshot size.');
      ctx.fillStyle = '#334865';
      ctx.font = '600 15px system-ui';
      ctx.fillText((index ? 'Mobile' : 'Desktop') + '   ·   ' + w + ' × ' + h, x, 35);
      ctx.fillStyle = '#c8d2e1';
      ctx.fillRect(x - 1, 55, w + 2, h + 2);
      ctx.drawImage(image, x, 56, w, h);
    }
    return canvas.toDataURL('image/png').split(',')[1];
  }
  const { result, exceptionDetails } = await browser.send('Runtime.evaluate', {
    expression: '(' + draw + ')(' + JSON.stringify([desktop, mobile]) + ')', awaitPromise: true, returnByValue: true
  }, sessionId);
  assert.ok(!exceptionDetails, exceptionDetails?.exception?.description);
  return Buffer.from(result.value, 'base64');
}

await new Promise((resolve, reject) => {
  server.on('error', reject);
  server.listen(0, '127.0.0.1', resolve);
});
const scratch = await mkdtemp(join(root, '.playground-qa-'));
let browser;
try {
  browser = launch(scratch);
  await browser.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: scratch, eventsEnabled: true });
  const desktop = await verifyViewport(browser, scratch, 1440, 900);
  const mobile = await verifyViewport(browser, scratch, 390, 844);
  const png = await proof(browser, desktop, mobile);
  assert.deepEqual(browser.errors, []);
  assert.equal(png.readUInt32BE(16), 3804);
  assert.equal(png.readUInt32BE(20), 1960);
  if (output) {
    await writeFile(output, png);
    console.log('PASS · QA artifact ' + output);
  }
} finally {
  server.close();
  server.closeAllConnections();
  try { await browser?.close(); }
  finally { await rm(scratch, { recursive: true, force: true }); }
}
