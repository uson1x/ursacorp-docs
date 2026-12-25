'use strict';

// Standalone, fictional June ledger. Dates are already in the report's local calendar.
const authors = [
  { authorId: 'mc', authorName: 'Maya Chen', role: 'Senior engineer' },
  { authorId: 'nr', authorName: 'Noah Reed', role: 'Product designer' },
  { authorId: 'sp', authorName: 'Sofia Patel', role: 'QA engineer' }
];
const projects = { ACME: 'Acme Retail', NOVA: 'Nova Labs' };
const epics = { 'ACME-90': 'Checkout', 'ACME-96': 'Order tracking', 'NOVA-40': 'Team onboarding' };

function work(id, day, author, epicKey, issue, issueSummary, hours) {
  const projectKey = epicKey.split('-')[0];
  return {
    worklogId: String(id), localDate: '2026-06-' + String(day).padStart(2, '0'),
    ...authors[author], projectKey, projectName: projects[projectKey],
    epicKey, epicSummary: epics[epicKey], issueKey: projectKey + '-' + issue,
    issueSummary, seconds: hours * 3600
  };
}

const entries = [
  work(4101, 8, 0, 'ACME-90', 142, 'Validate shipping addresses', 4),
  work(4102, 9, 1, 'NOVA-40', 61, 'Map the invite flow', 3),
  work(4103, 10, 2, 'ACME-90', 149, 'Test guest checkout', 3.5),
  work(4104, 11, 0, 'ACME-90', 147, 'Handle payment retries', 2.5),
  work(4105, 11, 1, 'ACME-96', 150, 'Design the shipment timeline', 4),
  work(4106, 12, 0, 'NOVA-40', 64, 'Expire unused invites', 2),
  work(4107, 15, 0, 'ACME-96', 155, 'Sync carrier events', 3.5),
  work(4108, 16, 2, 'ACME-96', 156, 'Check delivery alerts', 5),
  work(4109, 16, 1, 'NOVA-40', 65, 'Prototype the role picker', 4.5),
  work(4110, 17, 0, 'ACME-96', 157, 'Retry failed webhooks', 2.5),
  work(4111, 18, 1, 'NOVA-40', 68, 'Review empty states', 2),
  work(4112, 19, 1, 'NOVA-40', 69, 'Update invite copy', 0.75)
];

// Sent invoice INV-0621 stays fixed across edits. 4098 is outside this report,
// and 4112 was logged after invoicing. Neither belongs in the adjustment.
const invoiceCsv = `worklog_id,billed_amount,currency
4098,190.00,USD
4101,480.00,USD
4102,255.00,USD
4103,332.50,USD
4104,300.00,USD
4105,380.00,USD
4106,240.00,USD
4107,420.00,USD
4108,475.00,USD
4109,382.50,USD
4110,300.00,USD
4111,170.00,USD`;

const scopes = { 'author+project': 'Author + project', author: 'Author', project: 'Project', default: 'Default' };
function preset(name) {
  const june = '2026-06-01';
  return [
    { scope: 'author+project', key: 'Maya Chen|ACME', effectiveFrom: '2026-06-15',
      rate: { original: '120.00', correction: '130.00', discount: '115.00' }[name] },
    { scope: 'author', key: 'Maya Chen', effectiveFrom: june, rate: '120.00' },
    { scope: 'project', key: 'ACME', effectiveFrom: june, rate: '95.00' },
    { scope: 'default', key: '', effectiveFrom: june, rate: '85.00' }
  ];
}

// A small, independent implementation for the static site. The differential
// test exercises these same exports against the Jira app without shipping it.
function integer(value) {
  const n = Number(value);
  if (!Number.isSafeInteger(n)) throw new RangeError('Amount exceeds the supported cent range.');
  return n;
}

function parseCents(value) {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(value).trim());
  if (!match) throw new Error('Use a non-negative amount with up to two decimal places.');
  return integer(match[1] + (match[2] || '').padEnd(2, '0'));
}

function decimal(cents) {
  if (cents == null) return '';
  const digits = String(Math.abs(cents)).padStart(3, '0');
  return (cents < 0 ? '-' : '') + digits.slice(0, -2) + '.' + digits.slice(-2);
}

function currencyCode(input) {
  const currency = String(input).trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error('Use a three-letter currency code.');
  return currency;
}

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(value);
}

function rateRule({ scope, key = '', effectiveFrom, rate }) {
  if (!Object.hasOwn(scopes, scope)) throw new Error('Choose a rate scope.');
  if (!validDate(effectiveFrom)) throw new Error('Use a valid YYYY-MM-DD effective date.');
  key = key.trim();
  if ((scope === 'default') !== !key) throw new Error('Check the rate target.');
  if (scope === 'project') key = key.toUpperCase();
  if (scope === 'author+project') {
    const split = key.lastIndexOf('|');
    const author = key.slice(0, split).trim();
    const project = key.slice(split + 1).trim().toUpperCase();
    if (split < 1 || !author || !project) throw new Error('Use author|PROJECT.');
    key = author + '|' + project;
  }
  return { scope, key, effectiveFrom, rateCentsPerHour: parseCents(rate) };
}

function billableCents(seconds, rate) {
  if (![seconds, rate].every(n => Number.isSafeInteger(n) && n >= 0)) {
    throw new Error('Expected non-negative integer seconds and cents.');
  }
  // Round once per worklog, including exactly half a cent.
  return integer((BigInt(seconds) * BigInt(rate) + 1800n) / 3600n);
}

function priceWorklogs(logs, { currency, rules }) {
  const byTarget = new Map();
  const shadowed = new Set();
  rules.forEach((rule, index) => {
    const target = rule.scope + ':' + rule.key;
    if (!byTarget.has(target)) byTarget.set(target, new Map());
    const rates = byTarget.get(target);
    const prior = rates.get(rule.effectiveFrom);
    if (prior) shadowed.add(prior.index);
    rates.set(rule.effectiveFrom, { ...rule, index });
  });

  function resolve({ localDate, authorId, authorName, projectKey }) {
    if (!validDate(localDate)) return null;
    const project = projectKey?.toUpperCase();
    const people = [authorId, authorName?.trim()].filter(Boolean);
    // Find the first matching scope. Within a scope the newest date wins,
    // with ID before display name on ties, even for a combined rule.
    for (const [scope, keys] of [
      ['author+project', project ? people.map(person => person + '|' + project) : []],
      ['author', people], ['project', project ? [project] : []], ['default', ['']]
    ]) {
      let best;
      for (const key of keys) {
        const history = byTarget.get(scope + ':' + key);
        if (!history) continue;
        for (const [date, rate] of history) {
          if (date <= localDate && (!best || date > best.effectiveFrom)) best = rate;
        }
      }
      if (best) return best;
    }
    return null;
  }

  let unmatchedCount = 0, unmatchedSeconds = 0, grandTotalCents = null;
  const priced = logs.map(entry => {
    const rate = resolve(entry);
    const cents = rate ? billableCents(entry.seconds, rate.rateCentsPerHour) : null;
    if (cents === null) {
      unmatchedCount++;
      unmatchedSeconds += entry.seconds;
    } else grandTotalCents = integer((grandTotalCents ?? 0) + cents);
    return { ...entry, rate, billableCents: cents };
  });
  return {
    currency: currencyCode(currency), entries: priced, unmatchedCount, unmatchedSeconds,
    duplicateRuleCount: shadowed.size, shadowed, grandTotalCents
  };
}

// Read quoted fields, embedded newlines and doubled quotes without shifting
// columns. Only an unpriced raw billable_amount may be blank.
function invoiceRows(text) {
  const records = [];
  let record = [], value = '', quoted = false, closed = false;
  const source = text.replace(/^\uFEFF/, '') + '\n';
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (quoted) {
      if (ch !== '"') value += ch;
      else if (source[i + 1] === '"') { value += ch; i++; }
      else { quoted = false; closed = true; }
    } else if (ch === ',' || ch === '\r' || ch === '\n') {
      record.push(value);
      value = '';
      closed = false;
      if (ch !== ',') {
        if (record.length > 1 || record[0].trim()) records.push(record);
        record = [];
        if (ch === '\r' && source[i + 1] === '\n') i++;
      }
    } else if (closed || (ch === '"' && value)) throw new Error('Malformed invoice CSV.');
    else if (ch === '"') quoted = true;
    else value += ch;
  }
  if (quoted) throw new Error('Unclosed CSV quote.');
  const header = (records.shift() || []).map(name => name.trim().toLowerCase());
  if (new Set(header).size !== header.length || !header.includes('worklog_id') || !records.length) {
    throw new Error('Check invoice columns and rows.');
  }
  return records.map(fields => {
    if (fields.length !== header.length) throw new Error('Incorrect invoice column count.');
    return Object.fromEntries(header.map((key, i) => [key, fields[i]]));
  });
}

function reconcileInvoiceCsv(text, billing) {
  const invoice = new Map();
  for (const row of invoiceRows(text)) {
    const id = row.worklog_id.trim();
    if (!id || invoice.has(id)) throw new Error('Invoice worklog IDs must be present and unique.');
    if (row.currency && currencyCode(row.currency) !== billing.currency) throw new Error('Currency mismatch.');
    const amount = row.billed_amount ?? row.billable_amount;
    invoice.set(id, row.billed_amount === undefined && amount?.trim() === '' ? null : parseCents(amount));
  }
  const seen = new Set();
  const rows = billing.entries.map(entry => {
    const id = String(entry.worklogId ?? '').trim();
    if (!id || seen.has(id)) throw new Error('Report worklog IDs must be present and unique.');
    seen.add(id);
    const was = invoice.get(id) ?? null;
    const should = entry.billableCents;
    const status = !invoice.has(id) ? 'Report only' : was === null ? 'No previous amount'
      : should === null ? 'No rate' : 'Compared';
    invoice.delete(id);
    return { id, status, was, should, delta: status === 'Compared' ? should - was : null };
  });
  for (const [id, was] of invoice) rows.push({ id, status: 'Invoice only', was, should: null, delta: null });

  // A missing side of a comparison is never a zero-dollar amount.
  const compared = rows.filter(row => row.status === 'Compared');
  const sum = field => compared.length ? compared.reduce((n, row) => integer(n + row[field]), 0) : null;
  const wasCents = sum('was'), shouldCents = sum('should');
  return {
    currency: billing.currency, rows, comparedCount: compared.length, excludedCount: rows.length - compared.length,
    wasCents, shouldCents, deltaCents: compared.length ? shouldCents - wasCents : null
  };
}

function csvField(value) {
  let text = String(value ?? '');
  if (/^[=+@\t\r-]/.test(text) && !/^-?\d+(\.\d+)?$/.test(text)) text = "'" + text;
  return /[",\r\n]/.test(text) || text !== text.trim() ? '"' + text.replaceAll('"', '""') + '"' : text;
}

function toCsv(rows) {
  return '\uFEFF' + rows.map(row => row.map(csvField).join(',') + '\r\n').join('');
}

function formatRateCardCsv(rules) {
  return toCsv([['scope', 'key', 'effective_from', 'rate'], ...rules.map(rule => [
    rule.scope, /^'+[=+@-]/.test(rule.key) ? "'" + rule.key : rule.key,
    rule.effectiveFrom, decimal(rule.rateCentsPerHour)
  ])]);
}

function adjustmentToCsv(diff) {
  return toCsv([
    ['worklog_id', 'status', 'currency', 'was', 'should_be', 'delta'],
    ...diff.rows.map(row => [row.id, row.status, diff.currency, ...[row.was, row.should, row.delta].map(decimal)]),
    ['', 'Compared total', diff.currency, ...[diff.wasCents, diff.shouldCents, diff.deltaCents].map(decimal)]
  ]);
}

const hours = seconds => (seconds / 3600).toFixed(2);
const compare = (a, b) => a.label.localeCompare(b.label, 'en', { sensitivity: 'base' })
  || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0);
const bucket = () => ({ seconds: 0, cents: null, unpriced: 0 });

// Keep one set of totals for the on-screen rate breakdown and the wide CSV.
function buildPivot(billing, mode = 'project') {
  const columns = new Map(), rows = new Map(), total = bucket();
  for (const entry of billing.entries) {
    const project = mode === 'project';
    const key = project ? entry.projectKey : entry.epicKey;
    const name = project ? entry.projectName : entry.epicSummary;
    const group = key || (project ? '__unknown_project__' : '__no_epic__');
    const label = key ? [key, name].filter(Boolean).join(' ') : project ? 'Unknown project' : 'No epic';
    if (!columns.has(group)) columns.set(group, { ...bucket(), key: group, label, missing: !key });
    const id = entry.authorId || '__unknown_author__';
    if (!rows.has(id)) rows.set(id, {
      ...bucket(), id, label: entry.authorName || 'Unknown author', role: entry.role, cells: new Map()
    });
    const author = rows.get(id);
    if (!author.cells.has(group)) author.cells.set(group, { ...bucket(), rates: new Map() });
    const cell = author.cells.get(group);
    const rate = entry.rate?.rateCentsPerHour ?? null;
    if (!cell.rates.has(rate)) cell.rates.set(rate, { ...bucket(), rate, rule: entry.rate });
    for (const target of [total, columns.get(group), author, cell, cell.rates.get(rate)]) {
      target.seconds += entry.seconds;
      if (entry.billableCents == null) target.unpriced++;
      else target.cents = integer((target.cents ?? 0) + entry.billableCents);
    }
  }
  return {
    currency: billing.currency, mode, rows: [...rows.values()].sort(compare),
    columns: [...columns.values()].sort((a, b) => Number(a.missing) - Number(b.missing) || compare(a, b)), total
  };
}

function pivotToCsv({ currency, columns, rows, total }) {
  const labels = name => [name, name + ' billable (' + currency + ')',
    ...(total.unpriced ? [name + ' unpriced entries'] : [])];
  const fields = cell => [hours(cell?.seconds ?? 0), decimal(cell?.cents),
    ...(total.unpriced ? [cell?.unpriced ?? 0] : [])];
  return toCsv([
    ['Author', ...columns.flatMap(column => labels(column.label)), ...labels('Total')],
    ...rows.map(row => [row.label, ...columns.flatMap(column => fields(row.cells.get(column.key))), ...fields(row)]),
    ['Total', ...columns.flatMap(fields), ...fields(total)]
  ]);
}

const moneyFormat = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
function usd(cents, signed = false) {
  if (cents == null) return '—';
  return (signed && cents > 0 ? '+' : '') + moneyFormat.format(decimal(cents));
}

function startPlayground() {
  const $ = selector => document.querySelector(selector);
  const all = selector => [...document.querySelectorAll(selector)];
  const write = (id, text) => { document.getElementById(id).textContent = text; };
  const element = (tag, text, className = '') => {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    node.className = className;
    return node;
  };
  const names = authors.map(author => author.authorName);
  const keys = Object.keys(projects);
  const targets = {
    author: names, project: keys, default: [''],
    'author+project': names.flatMap(name => keys.map(key => name + '|' + key))
  };
  const logs = new Map(entries.map(entry => [entry.worklogId, entry]));
  const filters = {
    all: () => true, changed: row => !!row.delta,
    compared: row => row.delta !== null, excluded: row => row.delta === null
  };
  let filter = 'all';
  let report;

  function fillTargets(row, key) {
    const scope = row.querySelector('[name=scope]').value;
    const select = row.querySelector('[name=key]');
    select.replaceChildren(...targets[scope].map(value => new Option(value.replace('|', ' · ') || 'All others', value)));
    select.disabled = scope === 'default';
    if (targets[scope].includes(key)) select.value = key;
  }

  function appendRule(rule) {
    const row = $('#rule').content.firstElementChild.cloneNode(true);
    const scope = row.querySelector('[name=scope]');
    for (const [value, label] of Object.entries(scopes)) scope.add(new Option(label, value));
    scope.value = rule.scope;
    fillTargets(row, rule.key);
    row.querySelector('[name=effectiveFrom]').value = rule.effectiveFrom;
    row.querySelector('[name=rate]').value = rule.rate;
    $('#rules').append(row);
    return row;
  }

  function selectPreset(name) {
    for (const button of all('[data-preset]')) {
      button.setAttribute('aria-pressed', String(button.dataset.preset === name));
    }
  }

  function loadPreset(name) {
    selectPreset(name);
    $('#rules').replaceChildren();
    preset(name).forEach(appendRule);
    filter = 'all';
    calculate();
  }

  function renderPivot() {
    const { pivot, billing, diff } = report;
    const body = $('#pivot-rows');
    body.replaceChildren();
    for (const author of pivot.rows) {
      let first = true;
      for (const column of pivot.columns) {
        const cell = author.cells.get(column.key);
        if (!cell) continue;
        for (const line of cell.rates.values()) {
          const row = body.insertRow();
          const person = element('th', null, 'person');
          person.scope = 'row';
          const initials = author.label.split(' ').map(name => name[0]).join('');
          const avatar = element('span', initials, 'avatar ' + author.id);
          avatar.setAttribute('aria-hidden', 'true');
          person.append(avatar, element('span', author.label));
          person.title = author.role;
          if (!first) person.classList.add('repeat');
          first = false;
          const group = element('td');
          const badge = element('span', column.key, 'key ' + column.key.split('-')[0]);
          badge.title = column.label;
          group.append(badge);
          const rate = element('td', line.rate == null ? 'No rate' : usd(line.rate), 'num rate');
          if (line.rule) {
            rate.title = scopes[line.rule.scope] + ' from ' + line.rule.effectiveFrom;
            if (line.rule.scope === 'author+project') rate.classList.add('specific');
          } else rate.classList.add('missing');
          row.append(person, group, element('td', hours(line.seconds), 'num'), rate,
            element('td', usd(line.cents), 'num amount'));
        }
      }
    }
    write('pivot-label', billing.unmatchedCount ? 'Partial total' : 'Total');
    write('hours', hours(pivot.total.seconds));
    write('billable', usd(pivot.total.cents));
    const extra = diff.rows.find(row => row.status === 'Report only');
    let note = 'Each distinct rate appears on its own line.';
    if (billing.unmatchedCount) {
      note = billing.unmatchedCount + ' unpriced (' + hours(billing.unmatchedSeconds) + ' h). Only priced entries contribute to USD.';
    } else if (extra) {
      note = 'Includes ' + usd(extra.should) + ' for worklog #' + extra.id + ', which was missing from the invoice.';
    }
    write('coverage', note);
  }

  function renderDiff() {
    const body = $('#diff-rows');
    body.replaceChildren();
    const rows = report?.diff.rows ?? [];
    for (const button of all('[data-filter]')) {
      const key = button.dataset.filter;
      const label = key.charAt(0).toUpperCase() + key.slice(1);
      button.textContent = label + ' ' + rows.filter(filters[key]).length;
      button.setAttribute('aria-pressed', String(filter === key));
    }
    // Bring adjustments and exclusions to the top without reordering the CSV.
    const rank = row => row.delta ? 0 : row.delta === null ? 1 : 2;
    for (const line of rows.filter(filters[filter]).sort((a, b) => rank(a) - rank(b))) {
      const log = logs.get(line.id);
      const row = body.insertRow();
      row.dataset.id = line.id;
      if (!log) row.classList.add('invoice-only');
      const status = element('td', null, 'status');
      status.append(element('span', line.status, line.delta === null ? 'excluded' : 'matched'));
      const issue = element('td', null, 'task');
      if (log) issue.append(element('span', log.issueKey), ' ' + log.issueSummary);
      else issue.textContent = 'Outside this report';
      row.append(element('th', line.id, 'worklog'), element('td', log ? 'Jun ' + Number(log.localDate.slice(-2)) : '—', 'date'),
        issue, element('td', log?.authorName ?? '—', 'author'),
        element('td', log ? hours(log.seconds) : '—', 'num time'), status);
      for (const [label, cents] of [['Was', line.was], ['Should be', line.should], ['Delta', line.delta]]) {
        const cell = element('td', usd(cents, label === 'Delta'), 'num price');
        cell.dataset.label = label;
        if (label === 'Delta') cell.dataset.sign = Math.sign(cents);
        row.append(cell);
      }
    }
    if (report && !body.rows.length) {
      const cell = body.insertRow().insertCell();
      cell.colSpan = 9;
      cell.className = 'empty';
      cell.textContent = 'No worklogs match this filter.';
    }
  }

  function renderSummary() {
    const diff = report?.diff;
    write('compared', diff?.comparedCount ?? '—');
    write('excluded', diff?.excludedCount ?? '—');
    for (const id of ['was', 'should', 'delta']) {
      const value = diff?.[id + 'Cents'];
      for (const prefix of ['', 'total-']) {
        write(prefix + id, usd(value, id === 'delta'));
        if (id === 'delta') $('#' + prefix + id).dataset.sign = Math.sign(value ?? 0);
      }
    }
    if (!diff) return write('explanation', 'Correct the rate card to resume the comparison.');
    const changed = diff.rows.filter(filters.changed);
    const seconds = changed.reduce((sum, row) => sum + logs.get(row.id).seconds, 0);
    const action = diff.deltaCents > 0 ? 'Additional billing' : diff.deltaCents < 0 ? 'Credit due' : 'No net change';
    write('explanation', !diff.comparedCount ? 'No comparable amounts. All rows are excluded.'
      : !changed.length ? 'All compared worklogs match the sent invoice.'
      : action + ' for ' + hours(seconds) + ' hours across ' + changed.length + (changed.length === 1 ? ' worklog.' : ' worklogs.'));
  }

  function calculate() {
    const rows = all('.rule');
    const feedback = $('#feedback');
    const messages = [];
    report = null;
    write('download-status', '');
    write('rule-count', rows.length + (rows.length === 1 ? ' rule' : ' rules'));
    const rules = [];
    rows.forEach((row, index) => {
      const values = {};
      row.classList.remove('shadowed');
      for (const field of row.querySelectorAll('[name]')) {
        const label = field.parentElement.querySelector('span').textContent;
        field.setAttribute('aria-label', label + ', rule ' + (index + 1));
        field.removeAttribute('aria-invalid');
        values[field.name] = field.value;
      }
      row.querySelector('.remove').setAttribute('aria-label', 'Remove rule ' + (index + 1));
      try {
        rules.push(rateRule(values));
      } catch (error) {
        const name = validDate(values.effectiveFrom) ? 'rate' : 'effectiveFrom';
        row.querySelector('[name=' + name + ']').setAttribute('aria-invalid', 'true');
        messages.push('Rule ' + (index + 1) + '. ' + error.message);
      }
    });
    if (!messages.length) {
      try {
        const billing = priceWorklogs(entries, { currency: 'USD', rules });
        const diff = reconcileInvoiceCsv(invoiceCsv, billing);
        report = { billing, diff, rules, pivot: buildPivot(billing, $('#group').value) };
        for (const index of billing.shadowed) {
          rows[index].classList.add('shadowed');
          messages.push('Rule ' + (index + 1) + ' is superseded by a later row with the same target and date.');
        }
        if (!rules.length) messages.push('Add a rate or choose a preset to price these worklogs.');
      } catch (error) {
        messages.push(error.message);
      }
    }
    feedback.textContent = messages.join(' ');
    feedback.hidden = !messages.length;
    for (const button of all('[data-csv]')) {
      button.disabled = !report || (button.dataset.csv === 'rates' && !rules.length);
    }
    renderSummary();
    renderDiff();
    if (report) renderPivot();
    else {
      $('#pivot-rows').replaceChildren();
      write('hours', '—');
      write('billable', '—');
      write('coverage', 'Waiting for valid rates.');
    }
  }

  $('#rules').addEventListener('input', event => {
    if (event.target.name === 'scope') fillTargets(event.target.closest('.rule'));
    selectPreset(null);
    calculate();
  });
  $('#rules').addEventListener('click', event => {
    const remove = event.target.closest('.remove');
    if (!remove) return;
    const row = remove.closest('.rule');
    const next = row.nextElementSibling || row.previousElementSibling;
    row.remove();
    selectPreset(null);
    calculate();
    (next?.querySelector('.remove') ?? $('#add')).focus();
  });
  $('#add').addEventListener('click', () => {
    const row = appendRule({ scope: 'author', key: 'Noah Reed', effectiveFrom: '2026-06-15', rate: '85.00' });
    selectPreset(null);
    calculate();
    row.querySelector('select').focus();
  });
  for (const button of all('[data-preset]')) button.addEventListener('click', () => loadPreset(button.dataset.preset));
  $('#reset').addEventListener('click', () => {
    $('#group').value = 'project';
    loadPreset('correction');
  });
  $('#group').addEventListener('change', calculate);
  for (const button of all('[data-filter], .counts a')) {
    button.addEventListener('click', () => {
      filter = button.dataset.filter || button.id.replace('show-', '');
      renderDiff();
    });
  }
  for (const button of all('[data-csv]')) {
    button.addEventListener('click', () => {
      const kind = button.dataset.csv;
      const csv = kind === 'pivot' ? pivotToCsv(report.pivot)
        : kind === 'diff' ? adjustmentToCsv(report.diff) : formatRateCardCsv(report.rules);
      const names = { pivot: 'billable-pivot-by-' + report.pivot.mode, diff: 'adjustment-diff', rates: 'rate-card' };
      const anchor = document.createElement('a');
      anchor.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
      anchor.download = names[kind] + '_ACME-NOVA_2026-06-08_2026-06-21_USD.csv';
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(anchor.href), 30000);
      write('download-status', 'Requested download of ' + anchor.download);
    });
  }
  loadPreset('correction');
}

// Keep the browser script usable from a static server or a local file.
if (typeof document !== 'undefined') startPlayground();
if (typeof module !== 'undefined') {
  module.exports = {
    entries, invoiceCsv, preset, rateRule, billableCents, priceWorklogs, reconcileInvoiceCsv,
    toCsv, formatRateCardCsv, adjustmentToCsv, buildPivot, pivotToCsv
  };
}
