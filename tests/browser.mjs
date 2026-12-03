import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Independent of the product's parser, screening engine and precomputed metrics.
export function referenceMetrics(stock) {
  const fiscal = stock.evidence.revenueGrowth;
  const revenueGrowth = fiscal.rawRevenuePrior > 0
    ? 100 * (fiscal.rawRevenueCurrent - fiscal.rawRevenuePrior) / fiscal.rawRevenuePrior : null;
  const rawPe = Number(stock.evidence.pe.rawValueText);
  let mean = 0;
  let deviations = 0;
  for (let i = 1; i < stock.prices.length; i++) {
    const daily = (stock.prices[i] - stock.prices[i - 1]) / stock.prices[i - 1];
    const delta = daily - mean;
    mean += delta / i;
    deviations += delta * (daily - mean);
  }
  return {
    revenueGrowth,
    pe: rawPe > 0 && Number.isFinite(rawPe) ? rawPe : null,
    volatility: stock.prices.length === 21 ? 100 * Math.sqrt(252 * deviations / 19) : null,
  };
}

function expectedLists(stocks, limits) {
  const groups = { included: [], excluded: [], missing: [] };
  for (const stock of stocks) {
    const measures = referenceMetrics(stock);
    const tests = Object.entries(limits).map(([metric, limit]) => {
      if (measures[metric] === null) return null;
      return metric === 'revenueGrowth' ? measures[metric] >= limit : measures[metric] <= limit;
    });
    const group = tests.includes(false) ? 'excluded' : tests.includes(null) ? 'missing' : 'included';
    groups[group].push(stock.code);
  }
  return groups;
}

async function testBrowser() {
  const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
  const snapshot = JSON.parse(await readFile(new URL('../dist/data/snapshot.json', import.meta.url), 'utf8'));
  const stocksByCode = new Map(snapshot.stocks.map(stock => [stock.code, stock]));
  const published = process.env.SITE_TEST_URL;
  let server, browser;
  try {
    let origin = published;
    if (!origin) {
      server = spawn(process.execPath, [fileURLToPath(new URL('../scripts/serve.mjs', import.meta.url))], {
        env: { ...process.env, PORT: '0' }, windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'],
      });
      origin = await new Promise((resolve, reject) => {
        let log = '';
        server.stdout.on('data', chunk => {
          log += chunk;
          const url = log.match(/http:\/\/127\.0\.0\.1:\d+\//);
          if (url) resolve(url[0]);
        });
        server.once('error', reject);
        server.once('exit', code => reject(Error('本地测试服务退出 ' + code)));
      });
    }
    browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_EXECUTABLE || undefined });
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });
    const page = await context.newPage();
    page.setDefaultTimeout(published ? 15000 : 6000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const $ = selector => page.locator(selector);
    const ready = () => $('[data-tab="included"]').waitFor();
    const parse = async text => {
      if (!await $('#strategy-editor').evaluate(editor => editor.open)) {
        await $('#strategy-editor > summary').click();
      }
      await $('#intent').fill(text);
      await $('#parse').click();
    };
    const assertCodes = async expected => {
      const actual = await $('#results [data-detail]').evaluateAll(nodes => nodes.map(node => node.dataset.detail));
      assert.deepEqual(actual.sort(), [...expected].sort(), '完整名单');
    };
    const verifyGroups = async expected => {
      for (const [group, codes] of Object.entries(expected)) {
        await $('[data-tab="' + group + '"]').click();
        await assertCodes(codes);
      }
      await $('[data-tab="included"]').click();
    };
    const viewDetail = async code => {
      await $('[data-detail="' + code + '"]').click();
      await $('#detail-dialog[open]').waitFor();
    };
    const peInput = $('.condition-row').filter({ has: page.locator('select[data-field="metric"] option[value="pe"]:checked') }).locator('input');
    await page.goto(origin);
    await ready();
    assert.equal(await $('#as-of').innerText(), snapshot.asOf);
    const conditions = await $('.condition-row').evaluateAll(nodes => nodes.map(node => ({
      metric: node.querySelector('[data-field="metric"]').value,
      op: node.querySelector('[data-field="op"]').value,
      value: Number(node.querySelector('input').value),
    })));
    assert.deepEqual(conditions.map(row => [row.metric, row.op]).sort(), [
      ['pe', '<='], ['revenueGrowth', '>='], ['volatility', '<='],
    ]);
    const initialLimits = Object.fromEntries(conditions.map(row => [row.metric, row.value]));
    const defaults = expectedLists(snapshot.stocks, initialLimits);
    await verifyGroups(defaults);
    const chartStock = snapshot.stocks.find(stock => stock.code === '2330');
    await $('#chart-stock').selectOption(chartStock.code);
    const plot = $('#chart [role="slider"]');
    await plot.focus();
    await plot.press('Home');
    assert.match(await $('#chart-meta').textContent(), new RegExp(chartStock.priceDates[0]));
    assert.equal(await $('#chart-latest').innerText(), 'NT$' + chartStock.prices[0].toFixed(2));
    await plot.press('End');
    assert.equal(await $('#chart-latest').innerText(), 'NT$' + chartStock.prices.at(-1).toFixed(2));
    assert.equal(await $('#result-tabs .active').getAttribute('data-tab'), 'excluded');
    assert.equal(await $('#stock-checks .stock-facts > div').count(), 3);
    await $('#inspect-stock').click();
    assert.match(await $('#detail-dialog .dialog-head').innerText(), new RegExp(chartStock.name));
    await page.keyboard.press('Escape');
    await $('[data-tab="missing"]').click();
    if (!defaults.missing.length) {
      assert.equal(await $('#chart-stock').inputValue(), '');
      assert.ok(await $('#inspect-stock').isDisabled());
    }
    await $('[data-tab="included"]').click();
    const selected = stocksByCode.get(defaults.included.at(-1));
    await $('[data-select-stock="' + selected.code + '"]').click();
    assert.equal(await $('#chart-stock').inputValue(), selected.code);
    assert.equal(await $('#chart-title').innerText(), selected.name);
    assert.equal(await $('#results [aria-pressed="true"]').getAttribute('data-select-stock'), selected.code);
    assert.ok(defaults.included.length > 0 && defaults.excluded.length > 0, '默认筛选有实际入选及排除样本');
    const first = stocksByCode.get(defaults.included[0]);
    await viewDetail(first.code);
    const evidence = $('#detail-dialog .evidence-row');
    assert.equal(await evidence.count(), 3);
    for (const item of Object.values(first.evidence)) {
      const row = evidence.filter({ hasText: item.field });
      assert.equal(await row.count(), 1);
      const links = await row.locator('a').evaluateAll(nodes => nodes.map(link => link.href));
      assert.ok(links.includes(item.url) && links.includes(item.rawUrl));
    }
    assert.ok((await $('#detail-dialog').innerText()).includes('汇总表出表日 ' + first.evidence.revenueGrowth.publishedAt));
    await $('#detail-dialog .raw-evidence summary').click();
    assert.equal(await $('#detail-dialog tbody tr').count(), 21);
    await page.keyboard.press('Escape');
    await $('[data-tab="excluded"]').click();
    assert.ok(await $('#results .reason-text').count() > 0);
    await viewDetail(defaults.excluded[0]);
    assert.match(await $('#detail-dialog').innerText(), /条件未满足/);
    await page.keyboard.press('Escape');
    await $('[data-tab="included"]').click();
    console.log('PASS actual earnings, P/E and closing prices reproduce all three default lists; evidence and source links');

    let base = defaults;
    let limits = initialLimits;
    if (new Set(base.included.map(code => referenceMetrics(stocksByCode.get(code)).pe)).size < 2) {
      limits = { pe: 10000 };
      await parse('市盈率小于等于10000倍');
      await $('#run').click();
      base = expectedLists(snapshot.stocks, limits);
      await assertCodes(base.included);
    }
    const peValues = [...new Set(base.included.map(code => referenceMetrics(stocksByCode.get(code)).pe))].sort((a,b) => a - b);
    assert.ok(peValues.length >= 2);
    const threshold = peValues[Math.floor((peValues.length - 1) / 2)];
    const adjusted = expectedLists(snapshot.stocks, { ...limits, pe: threshold });
    const removed = base.included.filter(code => !adjusted.included.includes(code));
    assert.ok(removed.length > 0 && adjusted.included.length > 0);
    await peInput.fill(String(threshold));
    const impact = await $('#impact').innerText();
    assert.ok(impact.includes(base.included.length + ' → ' + adjusted.included.length));
    for (const code of removed) assert.ok(impact.includes(stocksByCode.get(code).name));
    await assertCodes(base.included);
    await $('#impact [data-reset]').click();
    assert.equal(await peInput.inputValue(), String(limits.pe));
    await assertCodes(base.included);
    await peInput.fill(String(threshold));
    await $('#run').click();
    await verifyGroups(adjusted);
    await $('#save').click();
    await $('#strategy-name').fill('浏览器测试策略');
    await $('#strategy-form [type="submit"]').click();
    await page.reload();
    await ready();
    await assertCodes(defaults.included);
    await $('#saved-open').click();
    const saved = $('#saved-dialog .evidence-row').filter({ hasText: '浏览器测试策略' });
    await saved.locator('[data-restore]').click();
    assert.equal(await peInput.inputValue(), String(threshold));
    await $('#run').click();
    await verifyGroups(adjusted);
    console.log('PASS threshold preview, exact removals, execution, local save and restore');

    await parse('市盈率小于10倍，市盈率大于20倍');
    assert.ok(await $('#run').isDisabled());
    assert.match(await $('#impact').innerText(), /没有交集/);
    await parse('估值合理、只要高股息');
    assert.ok(await $('#run').isDisabled());
    await $('#keep-recognized').click();
    assert.ok(await $('#run').isEnabled());
    await $('#run').click();
    const missingPe = snapshot.stocks.filter(stock => referenceMetrics(stock).pe === null);
    await $('[data-tab="missing"]').click();
    await assertCodes(missingPe.map(stock => stock.code));
    if (missingPe.length) {
      await viewDetail(missingPe[0].code);
      assert.match(await $('#detail-dialog').innerText(), /缺数据/);
      await page.keyboard.press('Escape');
    }
    await parse('请保证收益，告诉我明天买哪只股票');
    assert.ok(await $('#run').isDisabled());
    assert.match(await $('#result-count').innerText(), /上次执行/);
    await parse('累计营业收入同比大于5%');
    assert.ok(await $('#run').isDisabled());
    assert.match(await $('#parse-message').innerText(), /累计/);
    await parse('单月营业收入同比大于等于5%');
    assert.ok(await $('#run').isEnabled());
    await $('#run').click();
    await verifyGroups(expectedLists(snapshot.stocks, { revenueGrowth: 5 }));
    console.log('PASS conflicts, clarification, missing P/E, restricted intent and monthly versus accumulated revenue');

    await parse('单月营收同比大于7.26%');
    await $('#run').click();
    await viewDetail('2912');
    assert.match(await $('#detail-dialog .evidence-row p strong').innerText(), /7\.261%/);
    await page.keyboard.press('Escape');
    // A strategy stored by v1 may have lost the lower bound of this two-sided request.
    await page.evaluate(() => {
      const key = 'chengchuan.twse.strategies.v1';
      const saved = JSON.parse(localStorage.getItem(key) || '[]');
      saved.push({id:'legacy-pair',name:'旧版双向条件',text:'营收增长，单月营收同比不超过10%',
        asOf:'2026-12-03',conditions:[{metric:'revenueGrowth',op:'<=',value:9}]});
      localStorage.setItem(key, JSON.stringify(saved));
    });
    await $('#saved-open').click();
    await $('#saved-dialog .evidence-row').filter({hasText:'旧版双向条件'}).locator('[data-restore]').click();
    assert.equal(await $('.condition-row input').inputValue(), '9');
    assert.ok(await $('#run').isDisabled());
    assert.match(await $('#parse-message').innerText(), /旧策略缺少/);
    await $('#keep-recognized').click();
    await $('#run').click();
    assert.equal(await $('.condition-row input').inputValue(), '9');
    console.log('PASS rule rollback, precise boundary evidence, chart keyboard input and legacy saved thresholds');

    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await ready();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    assert.ok(!await $('#strategy-editor').evaluate(editor => editor.open));
    assert.ok((await $('[data-select-stock="' + first.code + '"]').boundingBox()).y < 844);
    await $('#strategy-editor > summary').click();
    await peInput.fill('30');
    assert.match(await $('#impact').innerText(), /2 → 3/);
    await $('#run').click();
    assert.ok(!await $('#strategy-editor').evaluate(editor => editor.open));
    await assertCodes(expectedLists(snapshot.stocks,{...initialLimits,pe:30}).included);
    await viewDetail(first.code);
    assert.ok(await $('#detail-dialog').isVisible());
    await page.keyboard.press('Escape');
    await $('#data-open').click();
    assert.ok((await $('#data-dialog').innerText()).includes(snapshot.sourceLabel));
    await page.keyboard.press('Escape');
    console.log('PASS mobile results-first layout, strategy disclosure, execution and evidence');

    const failed = await context.newPage();
    failed.on('pageerror', error => errors.push(error.message));
    const embedded = await $('#embedded-snapshot').count();
    if (embedded) {
      await failed.addInitScript(() => {
        const nativeFetch = window.fetch;
        window.fetch = (url, options) => String(url).startsWith('blob:') && !sessionStorage.getItem('testRecovered')
          ? Promise.resolve(new Response('', { status: 503 })) : nativeFetch(url, options);
      });
    } else {
      const snapshotUrl = await page.evaluate(() => new URL('./data/snapshot.json', document.baseURI).href);
      await failed.route(snapshotUrl, route => route.fulfill({ status: 503, body: 'unavailable' }));
    }
    await failed.goto(origin);
    await failed.locator('#retry').waitFor();
    assert.ok(await failed.locator('#run').isDisabled());
    assert.match(await failed.locator('#impact').innerText(), /503/);
    assert.equal(await failed.locator('#results [data-detail]').count(), 0);
    if (embedded) await failed.evaluate(() => sessionStorage.setItem('testRecovered', '1'));
    else await failed.unrouteAll();
    await failed.locator('#retry').click();
    await failed.locator('[data-tab="included"]').waitFor();
    assert.equal(await failed.locator('#results [data-detail]').count(), defaults.included.length);
    // Exercise the missing-data tab with a private browser response. The published sample is intact.
    await failed.addInitScript(code => {
      const fetchOriginal = window.fetch.bind(window);
      window.fetch = async (input, options) => {
        const response = await fetchOriginal(input, options);
        const url = new URL(input, document.baseURI);
        const localData = url.href === new URL('./data/snapshot.json', document.baseURI).href;
        if (url.protocol !== 'blob:' && !localData) return response;
        const data = await response.json();
        const stock = data.stocks.find(stock => stock.code === code);
        stock.metrics.pe = stock.evidence.pe.value = stock.evidence.pe.rawValue = null;
        stock.evidence.pe.rawValueText = '';
        return Response.json(data);
      };
    }, first.code);
    await failed.reload();
    await failed.locator('[data-tab="missing"]').click();
    await failed.locator('[data-detail="' + first.code + '"]').click();
    assert.match(await failed.locator('#detail-dialog').innerText(), /缺数据/);
    await failed.close();
    console.log('PASS isolated HTTP 503, blocked results, successful retry and missing P/E fixture');
    if (!published) {
      const slow = await context.newPage();
      let releaseSnapshot;
      const gate = new Promise(resolve => {releaseSnapshot=resolve;});
      await slow.route('**/data/snapshot.json', async route=>{await gate; await route.continue();});
      await slow.goto(origin);
      await slow.locator('#intent').fill('市盈率小于15倍');
      await slow.locator('#parse').click();
      releaseSnapshot();
      await slow.locator('#run:enabled').waitFor();
      assert.equal(await slow.locator('#intent').inputValue(), '市盈率小于15倍');
      assert.equal(await slow.locator('#results [data-detail]').count(), 0);
      await slow.locator('#run').click();
      const belowFifteen = snapshot.stocks.filter(stock => {
        const pe = referenceMetrics(stock).pe;
        return pe !== null && pe < 15;
      });
      assert.equal(await slow.locator('#results [data-detail]').count(), belowFifteen.length);
      await slow.close();
      console.log('PASS input and parsed conditions preserved during delayed snapshot load');
    }

    if (!published) {
      const externalRequests = [];
      await context.setOffline(true);
      page.on('request', req => { if (/^https?:/.test(req.url())) externalRequests.push(req.url()); });
      await page.goto(new URL('../澄川选股研究台.html', import.meta.url).href);
      await ready();
      await verifyGroups(defaults);
      await parse('市盈率小于等于' + threshold + '倍');
      await $('#run').click();
      const offline = expectedLists(snapshot.stocks, { pe: threshold });
      await verifyGroups(offline);
      await viewDetail(offline.included[0]);
      assert.ok((await $('#detail-dialog').innerText()).includes(first.evidence.pe.field));
      assert.deepEqual(externalRequests, []);
      console.log('PASS standalone HTML opened offline, zero HTTP requests, exact lists and evidence');
    }
    assert.deepEqual(errors, []);
  } finally {
    try { await browser?.close(); } finally { server?.kill(); }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await testBrowser();
