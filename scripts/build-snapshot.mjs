import { execFile } from 'node:child_process';
import { readFile, writeFile, rename } from 'node:fs/promises';
import { promisify } from 'node:util';
import { setTimeout } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

// This edition is pinned to the 21 weekday sessions in this specific window.
const first = '2026-11-05';
const last = '2026-12-03';
const period = '2026-10';
const previousPeriod = '2025-10';
const codes = '1101 1102 1216 1301 1303 2002 2207 2303 2308 2317 2330 2345 2357 2382 2412 2454 2603 2618 2881 2882 2891 2912 3008 3045'.split(' ');
const dailyResource = 'https://www.twse.com.tw/rwd/zh/afterTrading/BWIBBU_d?response=open_data';
const revenueResource = 'https://mopsfin.twse.com.tw/opendata/t187ap05_L.csv';
const dailyCatalog = 'https://data.gov.tw/dataset/11764';
const revenueCatalog = 'https://data.gov.tw/dataset/18420';
const peMethod = 'https://www.twse.com.tw/zh/trading/historical/bwibbu-day.html';
const license = {
  name: '政府資料開放授權條款－第1版', url: 'https://data.gov.tw/license',
  attribution: '金融監督管理委員會證券期貨局／臺灣證券交易所，2026 年，《盤後資訊 > 個股日本益比、殖利率及股價淨值比（依日期查詢）》與《上市公司每月營業收入彙總表》。此開放資料依政府資料開放授權條款第 1 版釋出，可依條款使用。本站選取部分個股並計算年化波動率。',
};
const dailyKeys = ['日期', '證券代號', '證券名稱', '收盤價', '本益比', '財報年/季'];
const revenueKeys = ['出表日期', '資料年月', '公司代號', '公司名稱', '產業別', '營業收入-當月營收', '營業收入-去年當月營收', '營業收入-去年同月增減(%)'];
const run = promisify(execFile);
const rawFile = new URL('../dist/data/source-rows.json', import.meta.url);
const outFile = new URL('../dist/data/snapshot.json', import.meta.url);
const dayResource = date => dailyResource + '&date=' + date.replaceAll('-', '');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const sessions = [];
for (const d = new Date(first + 'T00:00:00Z'); d.toISOString().slice(0, 10) <= last; d.setUTCDate(d.getUTCDate() + 1)) {
  if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) sessions.push(d.toISOString().slice(0, 10));
}
assert.equal(sessions.length, 21);

function csv(text) {
  const rows = [];
  let row = [], field = '', quoted = false;
  const data = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < data.length; i++) {
    const c = data[i];
    if (c === '"') {
      if (quoted && data[i + 1] === '"') { field += '"'; i++; }
      else quoted = !quoted;
    } else if (!quoted && c === ',') {
      row.push(field); field = '';
    } else if (!quoted && (c === '\n' || c === '\r')) {
      if (c === '\r' && data[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += c;
  }
  assert.ok(!quoted, 'Truncated quoted CSV field');
  if (row.length || field) { row.push(field); rows.push(row); }
  return rows;
}

async function selectedRows(url, keys, codeColumn) {
  const { stdout: bytes } = await run(process.platform === 'win32' ? 'curl.exe' : 'curl',
    ['--fail', '--silent', '--show-error', '--location', '--max-time', '25', '--retry', '2', url],
    { encoding: 'buffer', maxBuffer: 12 * 1024 * 1024 });
  const [header, ...records] = csv(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  const indexes = keys.map(key => {
    assert.ok(header.includes(key), 'Unexpected header: ' + key + ' ' + url);
    return header.indexOf(key);
  });
  const filtered = records.filter(row => codes.includes(row[header.indexOf(codeColumn)]));
  const rows = Object.fromEntries(filtered.map(row => [
    row[header.indexOf(codeColumn)], Object.fromEntries(keys.map((key, i) => [key, row[indexes[i]]])),
  ]));
  assert.equal(filtered.length, codes.length, 'Missing or duplicate sample in ' + url);
  assert.deepEqual(Object.keys(rows).sort(), [...codes].sort());
  return { url, sha256FullCsv: sha(bytes), rows };
}

async function download() {
  const revenue = await selectedRows(revenueResource, revenueKeys, '公司代號');
  const daily = {};
  for (const day of sessions) {
    daily[day] = await selectedRows(dayResource(day), dailyKeys, '證券代號');
    process.stdout.write(day + ' ');
    await setTimeout(350);
  }
  console.log();
  return { license, datasets: [dailyCatalog, revenueCatalog], revenue, daily };
}

function numeric(text) {
  const value = String(text).replaceAll(',', '').trim();
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value)) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function makeSnapshot(input) {
  assert.deepEqual(Object.keys(input.daily), sessions);
  assert.equal(input.revenue.url, revenueResource);
  const stocks = codes.map(code => {
    const revenue = input.revenue.rows[code];
    const publishedAt = (1911 + Number(revenue['出表日期'].slice(0, 3))) + '-' +
      revenue['出表日期'].slice(3, 5) + '-' + revenue['出表日期'].slice(5, 7);
    assert.match(revenue['出表日期'], /^\d{7}$/);
    assert.equal(revenue['資料年月'], '11510', 'New monthly release; use frozen extract to rebuild this edition');
    assert.ok(publishedAt >= period + '-31' && publishedAt <= last);
    const current = numeric(revenue['營業收入-當月營收']);
    const previous = numeric(revenue['營業收入-去年當月營收']);
    const growth = numeric(revenue['營業收入-去年同月增減(%)']);
    assert.ok(current !== null && previous > 0 && growth !== null);
    assert.ok(Math.abs(growth - (current - previous) / previous * 100) < 1e-8);
    const quotes = sessions.map(day => {
      const report = input.daily[day];
      assert.equal(report.url, dayResource(day));
      const row = report.rows[code];
      assert.equal(row['日期'], day.replaceAll('-', ''), 'Server substituted a different trading date');
      assert.equal(row['證券代號'], code);
      return row;
    });
    const prices = quotes.map(row => numeric(row['收盤價']));
    assert.ok(prices.every(p => p > 0));
    const returns = prices.slice(1).map((p, i) => p / prices[i] - 1);
    const mean = returns.reduce((x, y) => x + y, 0) / returns.length;
    const variance = returns.reduce((sum, r) => sum + (r - mean) ** 2, 0) / (returns.length - 1);
    const volatility = Math.sqrt(252 * variance) * 100;
    const end = quotes.at(-1);
    const rawPe = numeric(end['本益比']);
    const pe = rawPe > 0 ? rawPe : null;
    const amounts = '原表单位为新台币千元；出表日为整份汇总表的发布日期。';
    return {
      code, name: end['證券名稱'], exchange: 'TWSE', sector: revenue['產業別'],
      metrics: { revenueGrowth: growth, pe, volatility }, prices, priceDates: sessions,
      evidence: {
        revenueGrowth: {
          label: '单月营业收入同比', field: '營業收入-去年同月增減(%)', value: growth, unit: '%',
          date: '2026-10-31', period, comparisonPeriod: previousPeriod, publishedAt,
          disclosedAt: null, updatedAt: null,
          rawRevenueCurrent: current, rawRevenuePrior: previous, revenueUnit: '新台币千元',
          rawValueText: revenue['營業收入-去年同月增減(%)'], url: revenueCatalog, rawUrl: revenueResource,
          note: '2026年10月与2025年10月相比。' + amounts,
        },
        pe: {
          label: '市盈率', field: '本益比', value: pe, rawValue: rawPe, rawValueText: end['本益比'],
          unit: '倍', date: last, financialQuarter: end['財報年/季'], url: dailyCatalog, rawUrl: dayResource(last),
          note: '证交所以收盘价除以每股参考税后纯益，盈利基础为最近四季；无有效正值时保留空值。', methodologyUrl: peMethod,
        },
        volatility: {
          label: '20日年化波动率', field: '收盤價', value: volatility, unit: '%', date: last,
          start: first, observations: 21, returnCount: 20, rawUnit: '新台币/股', url: dailyCatalog, rawUrl: dayResource(last),
          note: '21个不复权收盘价形成20个简单日收益率，样本标准差乘以√252并转为百分比；除权息可影响结果。',
        },
      },
    };
  });
  return {
    asOf: last, marketTimeZone: 'Asia/Taipei', currency: 'TWD',
    universe: '台湾证券交易所上市公司固定样本（24只）',
    sourceLabel: '金融監督管理委員會證券期貨局／臺灣證券交易所开放数据',
    license, revenuePeriods: { current: period, comparison: previousPeriod, basis: 'single-month' },
    priceWindow: { first, last, priceCount: 21, returnCount: 20, frequency: 'trading-day' },
    sourceArchive: 'source-rows.json',
    sourceDatasets: [{ url: dailyCatalog, resource: dailyResource }, { url: revenueCatalog, resource: revenueResource }],
    methodology: {
      revenueGrowth: '2026年10月单月营业收入与2025年10月相比，取上市公司每月营收汇总表公布的同比百分比，保留原表精度。原始营收单位为新台币千元，以汇总表出表日核实当时可得。',
      pe: '2026年12月3日证交所公布的个股本益比（倍）。交易所采用近四季每股参考税后纯益，仅比较有效正值。',
      volatility: '2026年11月5日至12月3日的21个不复权收盘价（新台币/股）生成20个简单日收益，样本标准差乘以√252并转为百分比。除权息可能影响波动。',
    }, stocks,
  };
}

const refresh = process.argv[2] === '--download';
if (process.argv.length !== (refresh ? 3 : 2)) throw new Error('Usage: node scripts/build-snapshot.mjs [--download]');
const input = refresh ? await download() : JSON.parse(await readFile(rawFile, 'utf8'));
const result = makeSnapshot(input);
const serialized = JSON.stringify(result, null, 2) + '\n';
if (refresh) {
  // This command verifies a pinned edition against the provider; keep the archived edition immutable.
  const original = JSON.parse(await readFile(rawFile, 'utf8'));
  assert.deepEqual(makeSnapshot(original), result, 'Source values changed since the archived edition');
}
const temporary = new URL('snapshot-' + process.pid + '.tmp', outFile);
await writeFile(temporary, serialized, 'utf8');
await rename(temporary, outFile);
console.log(result.asOf + ', ' + result.stocks.length + ' stocks, 504 closes; SHA-256 ' + sha(serialized));
