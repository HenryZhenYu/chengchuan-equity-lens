export const metricKeys = ['revenueGrowth', 'pe', 'volatility'];

function isDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function sourceLink(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : '';
  } catch {
    return '';
  }
}

function sourceNumber(text) {
  if (typeof text !== 'string') return null;
  const field = text.trim().replaceAll(',', '');
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(field)) return null;
  const value = Number(field);
  return Number.isFinite(value) ? value : null;
}

function validateMetricInputs(stock, data) {
  const { revenueGrowth, pe, volatility } = stock.metrics;
  const { revenueGrowth: revenue, pe: valuation, volatility: window } = stock.evidence;

  if (pe !== null && (pe <= 0 || valuation.unit !== '倍' ||
      valuation.rawValue !== pe || sourceNumber(valuation.rawValueText) !== pe)) {
    throw new Error(stock.name + ' 的市盈率与原始本益比不一致。');
  }

  if (revenueGrowth !== null) {
    const { rawRevenueCurrent, rawRevenuePrior, period, comparisonPeriod } = revenue;
    const priorYear = String(Number(revenue.date.slice(0, 4)) - 1) + revenue.date.slice(4, 7);
    const calculated = (rawRevenueCurrent / rawRevenuePrior - 1) * 100;
    if (period !== revenue.date.slice(0, 7) || comparisonPeriod !== priorYear ||
        period !== data.revenuePeriods?.current || comparisonPeriod !== data.revenuePeriods?.comparison ||
        revenue.unit !== '%' || sourceNumber(revenue.rawValueText) !== revenueGrowth ||
        !Number.isFinite(rawRevenueCurrent) || !Number.isFinite(rawRevenuePrior) ||
        rawRevenuePrior <= 0 || !Number.isFinite(calculated) || Math.abs(calculated - revenueGrowth) > 1e-8) {
      throw new Error(stock.name + ' 的营收同比与原始月份、金额或百分比不一致。');
    }
  }

  if (volatility !== null) {
    const { prices, priceDates } = stock;
    const declared = data.priceWindow;
    if (prices.length !== 21 || priceDates.at(-1) !== data.asOf ||
        declared?.first !== priceDates[0] || declared.last !== data.asOf ||
        declared.priceCount !== 21 || declared.returnCount !== 20 ||
        window.start !== priceDates[0] || window.observations !== 21 || window.returnCount !== 20 ||
        window.unit !== '%') {
      throw new Error(stock.name + ' 的 20 日波动率缺少对应日期的 21 个收盘价。');
    }
    const returns = prices.slice(1).map((price, index) => price / prices[index] - 1);
    const mean = returns.reduce((sum, value) => sum + value, 0) / returns.length;
    const variance = returns.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (returns.length - 1);
    const calculated = 100 * Math.sqrt(252 * variance);
    if (!Number.isFinite(calculated) || volatility < 0 || Math.abs(calculated - volatility) > 1e-10) {
      throw new Error(stock.name + ' 的波动率与收盘价复算结果不一致。');
    }
  }
}

export function validateSnapshot(data) {
  if (!data || !isDate(data.asOf) || !data.universe || !data.sourceLabel ||
      !metricKeys.every(key => typeof data.methodology?.[key] === 'string') ||
      !Array.isArray(data.stocks) || !data.stocks.length) {
    throw new Error('快照缺少日期、来源或股票池。');
  }
  const codes = new Set();
  for (const stock of data.stocks) {
    if (!stock?.code || !stock.name || codes.has(stock.code) || !stock.metrics) {
      throw new Error('股票标识缺失、重复或没有指标记录。');
    }
    codes.add(stock.code);
    for (const key of metricKeys) {
      const value = stock.metrics[key];
      if (value !== null && !Number.isFinite(value)) throw new Error(stock.name + ' 的指标格式异常。');
      const evidence = stock.evidence?.[key];
      if (!evidence || !sourceLink(evidence.url) || !sourceLink(evidence.rawUrl) || !evidence.field ||
          !isDate(evidence.date) || evidence.date > data.asOf || evidence.value !== value) {
        throw new Error(stock.name + ' 的指标与来源、原值或日期不一致。');
      }
      if (value !== null && (key === 'revenueGrowth'
        ? !isDate(evidence.publishedAt) || evidence.publishedAt < evidence.date || evidence.publishedAt > data.asOf
        : evidence.date !== data.asOf)) {
        throw new Error(stock.name + ' 的数据在该截面不可用。');
      }
    }
    if (!Array.isArray(stock.prices) || !Array.isArray(stock.priceDates) ||
        stock.prices.length !== stock.priceDates.length ||
        stock.prices.some(price => !Number.isFinite(price) || price <= 0) ||
        stock.priceDates.some((date, i, dates) => !isDate(date) || date > data.asOf || (i && date <= dates[i - 1]))) {
      throw new Error(stock.name + ' 的价格序列不完整或日期异常。');
    }
    validateMetricInputs(stock, data);
  }
  return data;
}

export async function loadSnapshot(url, fetcher = fetch) {
  const response = await fetcher(url, { cache: 'no-cache' });
  if (!response.ok) throw new Error('快照请求失败（HTTP ' + response.status + '）。');
  return validateSnapshot(await response.json());
}

export function membershipChange(previous, current) {
  const members = rows => rows.filter(row => row.status === 'included').map(row => row.stock);
  const before = members(previous);
  const after = members(current);
  const beforeCodes = new Set(before.map(stock => stock.code));
  const afterCodes = new Set(after.map(stock => stock.code));
  return {
    before: before.length, after: after.length,
    added: after.filter(stock => !beforeCodes.has(stock.code)),
    removed: before.filter(stock => !afterCodes.has(stock.code)),
  };
}
