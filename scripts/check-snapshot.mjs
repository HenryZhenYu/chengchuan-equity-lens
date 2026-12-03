import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const load = async name => JSON.parse(await readFile(new URL('../dist/data/' + name, import.meta.url), 'utf8'));
const [snapshot, raw] = await Promise.all([load('snapshot.json'), load('source-rows.json')]);
assert.equal(snapshot.asOf, '2026-12-03');
assert.equal(snapshot.currency, 'TWD');
assert.equal(snapshot.stocks.length, 24);
assert.equal(new Set(snapshot.stocks.map(s => s.code)).size, 24);
const days = Object.keys(raw.daily).sort();
assert.equal(days.length, 21);
const number = text => text.trim() ? Number(text.replaceAll(',', '')) : NaN;
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-8, a + ' differs from ' + b);
for (const stock of snapshot.stocks) {
  const original = raw.revenue.rows[stock.code];
  const rev = stock.evidence.revenueGrowth;
  assert.equal(original['公司代號'], stock.code);
  assert.equal(stock.sector, original['產業別']);
  assert.equal(rev.rawRevenueCurrent, number(original['營業收入-當月營收']));
  assert.equal(rev.rawRevenuePrior, number(original['營業收入-去年當月營收']));
  assert.equal(rev.rawValueText, original['營業收入-去年同月增減(%)']);
  near(stock.metrics.revenueGrowth, (rev.rawRevenueCurrent / rev.rawRevenuePrior - 1) * 100);
  assert.equal(rev.publishedAt.split('-').join(''), String(Number(original['出表日期']) + 19110000));
  assert.ok(rev.publishedAt <= snapshot.asOf);
  assert.equal(rev.period, '2026-10');
  assert.equal(rev.comparisonPeriod, '2025-10');
  assert.equal(rev.disclosedAt, null);
  assert.equal(rev.updatedAt, null);
  assert.deepEqual(stock.priceDates, days);
  let mean = 0, m2 = 0;
  for (const [i, d] of days.entries()) {
    const row = raw.daily[d].rows[stock.code];
    assert.equal(row['證券代號'], stock.code);
    assert.equal(row['日期'], d.replaceAll('-', ''));
    assert.equal(stock.prices[i], number(row['收盤價']));
    if (i === 0) continue;
    const changePercent = (stock.prices[i] - stock.prices[i - 1]) / stock.prices[i - 1] * 100;
    const oldMean = mean;
    mean += (changePercent - oldMean) / i;
    m2 += (changePercent - oldMean) * (changePercent - mean);
  }
  near(stock.metrics.volatility, Math.sqrt(m2 / 19) * Math.sqrt(252));
  const quote = raw.daily[snapshot.asOf].rows[stock.code];
  assert.equal(stock.name, quote['證券名稱']);
  const pe = number(quote['本益比']);
  assert.equal(stock.metrics.pe, Number.isFinite(pe) && pe > 0 ? pe : null);
  assert.equal(stock.evidence.pe.rawValueText, quote['本益比']);
  for (const key of ['pe', 'revenueGrowth', 'volatility']) {
    assert.equal(stock.evidence[key].value, stock.metrics[key]);
  }
}
// Directly observed rows from a second read of the two catalog resources.
const cement = snapshot.stocks.find(s => s.code === '1101');
assert.equal(cement.prices[days.indexOf('2026-11-26')], 24.95);
assert.equal(cement.prices.at(-1), 25);
assert.equal(cement.metrics.pe, 71.43);
assert.equal(cement.evidence.revenueGrowth.rawRevenueCurrent, 16357176);
assert.equal(cement.evidence.revenueGrowth.rawRevenuePrior, 13882248);
console.log('Verified 24 companies, 504 dated raw closing prices, 24 monthly comparisons, 24 P/E entries and 24 independently recomputed volatility results.');
