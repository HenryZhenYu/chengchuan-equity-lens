import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parseIntent, screen } from '../dist/engine.mjs';
import { membershipChange, loadSnapshot, sourceLink, validateSnapshot } from '../dist/snapshot.mjs';
import { referenceMetrics } from './browser.mjs';

const readData = name => JSON.parse(readFileSync(new URL('../dist/data/' + name, import.meta.url), 'utf8'));
const snapshot = readData('snapshot.json');
const sources = readData('source-rows.json');

test('the public snapshot matches the licensed extracts, release dates and original units', () => {
  const stocks = validateSnapshot(snapshot).stocks;
  assert.equal(snapshot.marketTimeZone, 'Asia/Taipei');
  assert.equal(snapshot.currency, 'TWD');
  assert.equal(snapshot.asOf, '2026-12-03');
  assert.equal(stocks.length, 24);
  assert.equal(snapshot.license.url, 'https://data.gov.tw/license');
  assert.equal(sourceLink('javascript:alert(1)'), '');
  const sessions = Object.keys(sources.daily).sort();
  assert.equal(sessions.length, 21);
  assert.equal(sessions[0], '2026-11-05');
  assert.equal(sessions.at(-1), snapshot.asOf);
  for (const stock of stocks) {
    assert.equal(stock.exchange, 'TWSE');
    assert.deepEqual(stock.priceDates, sessions, stock.code);
    const last = sources.daily[snapshot.asOf].rows[stock.code];
    assert.equal(stock.name, last['證券名稱']);
    assert.equal(stock.evidence.pe.rawValueText, last['本益比']);
    assert.deepEqual(stock.prices, sessions.map(day => {
      const row = sources.daily[day].rows[stock.code];
      assert.equal(row['日期'], day.replaceAll('-', ''));
      return Number(row['收盤價']);
    }), stock.code);
    const issuer = sources.revenue.rows[stock.code];
    const fiscal = stock.evidence.revenueGrowth;
    assert.equal(issuer['資料年月'], '11510');
    assert.equal(fiscal.period, '2026-10');
    assert.equal(fiscal.comparisonPeriod, '2025-10');
    const released = issuer['出表日期'];
    const releaseDate = (Number(released.slice(0, 3)) + 1911) + '-' + released.slice(3, 5) + '-' + released.slice(5, 7);
    assert.equal(fiscal.publishedAt, releaseDate);
    assert.ok(fiscal.date <= releaseDate && releaseDate <= snapshot.asOf);
    assert.equal(fiscal.revenueUnit, '新台币千元');
    assert.equal(fiscal.rawRevenueCurrent, Number(issuer['營業收入-當月營收']));
    assert.equal(fiscal.rawRevenuePrior, Number(issuer['營業收入-去年當月營收']));
    assert.equal(fiscal.rawValueText, issuer['營業收入-去年同月增減(%)']);
    const expected = referenceMetrics(stock);
    assert.ok(Math.abs(stock.metrics.revenueGrowth - expected.revenueGrowth) < 1e-8, stock.code);
    assert.equal(stock.metrics.pe, expected.pe, stock.code);
    assert.ok(Math.abs(stock.metrics.volatility - expected.volatility) < 1e-10, stock.code);
  }
});

test('an invalid security, source, value or as-of date fails validation', () => {
  const changes = {
    duplicate: data => data.stocks.push(data.stocks[0]),
    'non-numeric PE': data => { data.stocks[0].metrics.pe = '20'; },
    'duplicate trading day': data => { data.stocks[0].priceDates[1] = data.stocks[0].priceDates[0]; },
    'missing source': data => { data.stocks[0].evidence.pe.url = ''; },
    'metric evidence mismatch': data => { data.stocks[0].evidence.volatility.value += 1; },
    'later publication': data => { data.stocks[0].evidence.revenueGrowth.publishedAt = '2027-01-01'; },
    'undated positive metric': data => { delete data.stocks[0].evidence.revenueGrowth.publishedAt; },
    'old valuation': data => { data.stocks.find(stock => stock.metrics.pe > 0).evidence.pe.date = '2026-11-10'; },
  };
  for (const [label, change] of Object.entries(changes)) {
    const data = structuredClone(snapshot);
    change(data);
    assert.throws(() => validateSnapshot(data), label);
  }
});

test('a numeric filter value requires reproducible raw inputs and dates', () => {
  const changes = {
    'empty price history': stock => { stock.prices = []; stock.priceDates = []; },
    'short price history': stock => { stock.prices.pop(); stock.priceDates.pop(); },
    'series ends before the cutoff': stock => {
      stock.priceDates = stock.priceDates.map(day => new Date(Date.parse(day) - 86400000).toISOString().slice(0, 10));
      stock.evidence.volatility.start = stock.priceDates[0];
    },
    'different closing price': stock => { stock.prices[8] *= 1.2; },
    'percentage expressed as a fraction': stock => {
      stock.metrics.volatility = stock.evidence.volatility.value /= 100;
    },
    'quote disagrees with positive PE': stock => { stock.metrics.pe = stock.evidence.pe.value = 1; },
    'zero quote cannot prove positive PE': stock => { stock.evidence.pe.rawValueText = '0.00'; },
    'missing revenue amount': stock => { stock.evidence.revenueGrowth.rawRevenueCurrent = null; },
    'zero prior revenue': stock => { stock.evidence.revenueGrowth.rawRevenuePrior = 0; },
    'different revenue percentage': stock => {
      stock.metrics.revenueGrowth = stock.evidence.revenueGrowth.value = 5;
      stock.evidence.revenueGrowth.rawValueText = '5';
    },
    'different comparison month': stock => { stock.evidence.revenueGrowth.comparisonPeriod = '2025-09'; },
  };
  for (const [label, change] of Object.entries(changes)) {
    const data = structuredClone(snapshot);
    change(data.stocks[0]);
    assert.throws(() => validateSnapshot(data), label);
  }
});

test('unavailable inputs stay unresolved for the corresponding filter', () => {
  const data = structuredClone(snapshot);
  const stock = data.stocks[0];
  stock.metrics.pe = stock.evidence.pe.value = stock.evidence.pe.rawValue = null;
  stock.evidence.pe.rawValueText = '--';
  stock.metrics.revenueGrowth = stock.evidence.revenueGrowth.value = null;
  stock.evidence.revenueGrowth.rawRevenuePrior = null;
  stock.evidence.revenueGrowth.rawValueText = '';
  stock.metrics.volatility = stock.evidence.volatility.value = null;
  stock.prices = [];
  stock.priceDates = [];
  validateSnapshot(data);
  const conditions = parseIntent('经营改善、估值合理、走势相对稳定').conditions;
  for (const condition of conditions) {
    assert.equal(screen([stock], [condition])[0].status, 'missing', condition.metric);
  }
});

test('the delivered example has independently reproducible, exact threshold changes', () => {
  const conditions = parseIntent('经营改善、估值合理、走势相对稳定').conditions;
  const baseline = screen(snapshot.stocks, conditions);
  for (const [limit, includes, adds, removes] of [
    [25, ['2912', '3045'], [], []],
    [20, ['2912'], [], ['3045']],
    [30, ['2412', '2912', '3045'], ['2412'], []],
  ]) {
    const conditionsAtLimit = conditions.map(c => c.metric === 'pe' ? { ...c, value: limit } : c);
    const actual = screen(snapshot.stocks, conditionsAtLimit);
    const change = membershipChange(baseline, actual);
    assert.deepEqual(actual.filter(r => r.status === 'included').map(r => r.stock.code).sort(), includes);
    assert.deepEqual(change.added.map(s => s.code).sort(), adds);
    assert.deepEqual(change.removed.map(s => s.code).sort(), removes);
  }
});

test('http, JSON and transport failures reach the UI caller', async () => {
  await assert.rejects(() => loadSnapshot('fixture', async () => new Response(null, { status: 503 })), /503/);
  await assert.rejects(() => loadSnapshot('fixture', async () => new Response('{')), SyntaxError);
  await assert.rejects(() => loadSnapshot('fixture', async () => { throw Error('offline'); }), /offline/);
});
