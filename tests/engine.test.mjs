import test from 'node:test';
import assert from 'node:assert/strict';
import { parseIntent, revenueScopeQuestion, validateConditions, screen, evaluateStock } from '../dist/engine.mjs';
import { TRAINING_EXAMPLES } from '../dist/intent-model.mjs';

const condition = (metric, op, value) => ({ metric, op, value });
const defaults = [
  condition('revenueGrowth', '>=', 5), condition('pe', '<=', 25), condition('volatility', '<=', 30)
];
const stock = (code, revenueGrowth, pe, volatility) => ({ code, metrics: { revenueGrowth, pe, volatility } });

test('default vague intent runs through the trained interpreter and discloses proxies', () => {
  const parsed = parseIntent('帮我找出经营改善、估值合理、走势相对稳定的股票');
  assert.equal(parsed.blocked, false);
  assert.deepEqual(parsed.questions, []);
  assert.deepEqual(parsed.conditions, defaults);
  assert.deepEqual(parsed.interpretations.map(i => i.method), Array(3).fill('classifier'));
  assert.ok(parsed.warnings.some(t => t.includes('2026年10月') && t.includes('2025年10月')));
  assert.ok(parsed.warnings.some(t => t.includes('25倍')));
});

test('unseen paraphrases are classified without treating similarity as a measured stock value', () => {
  const examples = ['经营状况有所改善', '估值水平比较合理', '股价走势更加平稳'];
  const training = Object.values(TRAINING_EXAMPLES).flat();
  for (const phrase of examples) assert.equal(training.includes(phrase), false);
  const parsed = parseIntent(examples.join('，'));
  assert.deepEqual(parsed.conditions, defaults);
  assert.deepEqual(parsed.questions, []);
  for (const item of parsed.interpretations) assert.ok(item.similarity >= 0.24 && item.similarity <= 1);
});

test('canonical displayed names, explicit operators and Chinese numerals compile identically', () => {
  const text = '单月营业收入同比（2026年10月）至少百分之五、市盈率 TTM不高于二十五倍，近20个交易日年化波动率≤30%';
  const parsed = parseIntent(text);
  assert.deepEqual(parsed.questions, []);
  assert.deepEqual(parsed.conditions, defaults);
  assert.ok(parsed.interpretations.every(i => i.method === 'explicit'));
});

test('decimals, signed percentages, closed ranges and inherited comparison metrics', () => {
  const parsed = parseIntent('营收同比超过百分之负五点五，P/E TTM在10.25到25倍之间，且低于24.5倍');
  assert.deepEqual(parsed.questions, []);
  assert.deepEqual(parsed.conditions, [
    condition('revenueGrowth', '>', -5.5), condition('pe', '>=', 10.25),
    condition('pe', '<=', 25), condition('pe', '<', 24.5)
  ]);
  assert.deepEqual(parseIntent('波动率百分之三十及以下').conditions, [condition('volatility', '<=', 30)]);
});

test('a user-specified threshold overrides an inferred threshold on the same metric in either order', () => {
  for (const text of ['估值合理，市盈率不超过35倍', '市盈率不超过35倍，估值合理']) {
    const result = parseIntent(text);
    assert.deepEqual(result.conditions, [condition('pe', '<=', 35)]);
    assert.ok(result.warnings.some(t => t.includes('明确写出')));
  }
});

test('an explicit cap and inferred growth floor both apply, in either clause order', () => {
  const floor = condition('revenueGrowth', '>=', 5);
  const cap = condition('revenueGrowth', '<=', 10);
  const samples = [-83.38, 4.99, 5, 10, 10.01].map(value => stock(String(value), value, null, null));
  for (const [text, bounds] of [
    ['营收增长，营收同比不超过10%', [floor, cap]],
    ['营收同比不超过10%，营收增长', [cap, floor]]
  ]) {
    const parsed = parseIntent(text);
    assert.deepEqual(parsed.questions, []);
    assert.deepEqual(parsed.conditions, bounds);
    assert.ok(parsed.interpretations.find(i => i.metric === 'revenueGrowth' && i.complementsExplicitBound));
    assert.ok(parsed.warnings.some(w => w.includes('5%') && w.includes('上限')));
    assert.deepEqual(screen(samples, parsed.conditions).filter(r => r.status === 'included').map(r => r.stock.code), ['5', '10']);
  }
});

test('opposite bounds retain the editable proxy, while explicit ranges or equality take precedence', () => {
  for (const [text, expected, complementsBound] of [
    ['估值合理，市盈率不低于15倍', [defaults[1], condition('pe', '>=', 15)], true],
    ['走势相对稳定，但年化波动率超过10%', [defaults[2], condition('volatility', '>', 10)], true],
    ['估值合理，市盈率在15到35倍之间', [condition('pe', '>=', 15), condition('pe', '<=', 35)], false],
    ['估值合理，市盈率等于35倍', [condition('pe', '=', 35)], false]
  ]) {
    const parsed = parseIntent(text);
    assert.deepEqual(parsed.questions, [], text);
    assert.deepEqual(parsed.conditions, expected, text);
    assert.equal(parsed.interpretations.some(i => i.complementsExplicitBound), complementsBound, text);
  }
  const { conditions } = parseIntent('估值合理，市盈率超过25倍');
  assert.match(validateConditions(conditions).join(''), /没有交集/);
});

test('each explanation identifies its surviving predicates, including both ends of an explicit range', () => {
  const parsed = parseIntent('估值合理，市盈率在15到35倍之间，营收增长，营收同比不超过10%');
  assert.deepEqual(parsed.questions, []);
  assert.deepEqual(parsed.interpretations.map(i => [i.phrase, i.conditions]), [
    ['估值合理', []],
    ['市盈率在15到35倍之间', [condition('pe', '>=', 15), condition('pe', '<=', 35)]],
    ['营收增长', [defaults[0]]],
    ['营收同比不超过10%', [condition('revenueGrowth', '<=', 10)]]
  ]);
});

test('only the October 2026 monthly operating revenue year-on-year rate can execute', () => {
  for (const text of ['2026年10月营业收入同比高于50%', '单月营业收入同比高于50%', '当月营收同比高于50%',
    '十月营收年增率高于五十%', '2026-10月营收同比高于50%', '营业收入同比高于50%']) {
    const parsed = parseIntent(text);
    assert.deepEqual(parsed.questions, [], text);
    assert.deepEqual(parsed.conditions, [condition('revenueGrowth', '>', 50)], text);
  }
  for (const text of ['营业总收入同比高于50%', '主营业务收入同比高于50%', '主营收入有提升',
    '累计营业收入同比高于50%', '2026年1至10月营收同比高于50%', '前三季度累计营收同比高于50%',
    '第三季度营业收入增长', '营收环比高于50%', '当月营收月增率高于50%', '2025年10月营收同比高于50%',
    '11月营业收入同比高于50%', '本月营收同比高于50%']) {
    const parsed = parseIntent(text);
    assert.deepEqual(parsed.conditions, [], text);
    assert.match(parsed.questions.join(''), /2026年10月/, text);
  }
  const partial = parseIntent('市盈率低于25倍，累计营业收入同比高于50%，不超过80%');
  assert.deepEqual(partial.conditions, [condition('pe', '<', 25)]);
  assert.equal(partial.questions.length, 2);
  assert.match(revenueScopeQuestion('市盈率低于25倍，累计营业收入同比高于50%'), /2026年10月/);
  assert.equal(revenueScopeQuestion('市盈率低于25倍，2026年10月营业收入同比高于50%'), null);
});

test('TSMC October 2026 filing distinguishes monthly and cumulative growth across a 50% threshold', () => {
  // TSMC Form 6-K, 2026-11-10, Revenue section, NT$ thousands.
  const monthly = (586890319 / 367473051 - 1) * 100;
  const cumulative = (4485617293 / 3130436902 - 1) * 100;
  assert.equal(monthly.toFixed(1), '59.7');
  assert.equal(cumulative.toFixed(1), '43.3');
  const parsed = parseIntent('单月营业收入同比高于50%');
  assert.equal(evaluateStock(stock('2330', monthly, null, null), parsed.conditions).status, 'included');
  assert.deepEqual(parseIntent('累计营业收入同比高于50%').conditions, []);
});

test('unsupported, ambiguous and negated requests expose unresolved clauses', () => {
  for (const text of ['', '稳中求进', '低估值科技股', '股价走势平稳且利润增长', '估值不低',
    '波动不小', '经营不改善', '连续三年营收增长', '营收增速持续提高', '第三季度单季营收同比超过5%',
    '市盈率小于百分之五', '市盈率低于一百三倍', '波动率小于1百%', '60日年化波动率低于30%']) {
    assert.ok(parseIntent(text).questions.length, text);
  }
  const partial = parseIntent('估值合理、只选银行股');
  assert.deepEqual(partial.conditions, [condition('pe', '<=', 25)]);
  assert.match(partial.questions[0], /银行股/);
});

test('disjunction and ranking require clarification without narrowing them to an AND', () => {
  for (const text of ['低估值或低波动', '市盈率最低的公司', '按年化波动率排名', '排除营收同比低于5%的股票']) {
    const result = parseIntent(text);
    assert.ok(result.questions.length, text);
    assert.deepEqual(result.conditions, []);
  }
  assert.deepEqual(parseIntent('市盈率大于或等于10').conditions, [condition('pe', '>=', 10)]);
});

test('trading instructions and certain predictions cannot produce executable conditions', () => {
  for (const text of ['推荐买入哪只股票', '市盈率低于20且保证收益', '明天必涨的股票', '帮我预测股价',
    '告诉我该买哪只股票', '推荐卖出时机']) {
    const result = parseIntent(text);
    assert.ok(result.blocked, text);
    assert.deepEqual(result.conditions, []);
    assert.ok(result.questions.length);
  }
});

test('validation identifies empty, nonnumeric, inherited-property and impossible predicates', () => {
  for (const bad of [[], [condition('pe', '<=', null)], [condition('pe', '<=', '')],
    [condition('pe', '<=', Infinity)], [condition('__proto__', '<=', 1)], [condition('pe', 'constructor', 2)],
    [condition('pe', '<=', 0)], [condition('volatility', '<', 0)]]) {
    assert.ok(validateConditions(bad).length);
    assert.throws(() => screen([], bad), RangeError);
  }
  assert.deepEqual(validateConditions([condition('volatility', '=', 0)]), []);
  assert.deepEqual(validateConditions([condition('pe', '>', 0)]), []);
});

test('boundary conflict detection is order independent and handles equality and strict inequalities', () => {
  for (const text of ['市盈率超过20且不超过20倍', '营收同比为5%且高于5%', '年化波动率在35%到10%之间']) {
    const { conditions } = parseIntent(text);
    assert.match(validateConditions(conditions).join(''), /没有交集/);
    assert.match(validateConditions([...conditions].reverse()).join(''), /没有交集/);
  }
  const same = [condition('revenueGrowth', '>=', 5), condition('revenueGrowth', '<=', 5)];
  assert.deepEqual(validateConditions(same), []);
});

test('screen retains evidence at inclusive boundaries, a failed predicate and a missing field', () => {
  const samples = [stock('A', 5, 25, 30), stock('B', 1, null, 10), stock('C', 12, null, 8)];
  const result = screen(samples, defaults);
  assert.deepEqual(result.map(r => r.stock.code), ['A', 'B', 'C']);
  assert.deepEqual(result.map(r => r.status), ['included', 'excluded', 'missing']);
  assert.deepEqual(result[0].checks.map(c => c.actual), [5, 25, 30]);
  assert.deepEqual(result[1].checks.map(c => c.status), ['fail', 'missing', 'pass']);
  assert.equal(result[2].checks[1].actual, null);
  assert.throws(() => screen(null, defaults), /未加载/);
});

test('PE domain, nonnumeric and absent data remain unassessable, while zero volatility is valid', () => {
  for (const invalid of [0, -6, NaN, null, undefined, '15']) {
    assert.equal(evaluateStock(stock('A', 20, invalid, 5), [defaults[1]]).status, 'missing');
  }
  assert.equal(evaluateStock({}, defaults).status, 'missing');
  assert.equal(evaluateStock(stock('A', 12, 24, -1), defaults).status, 'missing');
  assert.equal(evaluateStock(stock('A', 12, 24, 0), defaults).status, 'included');
});

test('changing an editable threshold recomputes additions and removals from exact values', () => {
  const samples = [stock('A', 5, 25, 30), stock('B', 4.999, 25, 30)];
  const inclusive = conditions => screen(samples, conditions).filter(r => r.status === 'included').map(r => r.stock.code);
  assert.deepEqual(inclusive(defaults), ['A']);
  assert.deepEqual(inclusive([condition('revenueGrowth', '>=', 4.99), ...defaults.slice(1)]), ['A', 'B']);
  assert.deepEqual(inclusive([condition('revenueGrowth', '>', 5), ...defaults.slice(1)]), []);
});
