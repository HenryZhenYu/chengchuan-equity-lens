import { classifyPreference } from './intent-model.mjs';

export const METRICS = {
  revenueGrowth: { label: '单月营业收入同比', period: '2026年10月', unit: '%', defaultOp: '>=', defaultValue: 5 },
  pe: { label: '市盈率 TTM', unit: '倍', defaultOp: '<=', defaultValue: 25 },
  volatility: { label: '20日年化波动率', unit: '%', defaultOp: '<=', defaultValue: 30 }
};
const compare = {
  '>': (a, b) => a > b, '>=': (a, b) => a >= b, '<': (a, b) => a < b,
  '<=': (a, b) => a <= b, '=': (a, b) => a === b
};
const opLabel = { '>=': '≥', '<=': '≤', '>': '>', '<': '<', '=': '=' };
const alias = [
  ['revenueGrowth', /^(?:(?:2026年|115年)?10月份?|2026-10月?)?(?:单月|当月|月度|月)?(?:营业收入|营收|收入)(?:同比增长率|同比增速|同比增长|同比增幅|年增率|增长率|增速|增长|同比|增幅)(?:\((?:2026年10月|单月|当月)\))?/i],
  ['pe', /^(?:市盈率(?:\s*\(?TTM\)?)?|P\/?E(?:[\s-]*TTM)?)/i],
  ['volatility', /^(?:(?:近|最近)?(?:20|二十)(?:个交易日|交易日|日))?(?:(?:股价|价格|收益率)?(?:年化)?波动率|年化波动)/i]
];
const synonyms = {
  '>=': ['大于等于', '大于或等于', '不低于', '不小于', '至少达到', '至少为', '至少', '达到', '>=', '≥'],
  '<=': ['小于等于', '小于或等于', '不超过', '不高于', '不大于', '不得超过', '最多为', '最多', '至多', '<=', '≤'],
  '>': ['严格大于', '大于', '高于', '超过', '多于', '>'],
  '<': ['严格小于', '小于', '低于', '少于', '不足', '<'],
  '=': ['恰好为', '等于', '正好为', '为', '=', '＝']
};
const tokens = Object.entries(synonyms).flatMap(([op, words]) => words.map(word => ({ op, word })))
  .sort((a, b) => b.word.length - a.word.length);
const DIGITS = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
function chineseNumber(literal) {
  const [integer, fraction] = literal.split('点');
  if (/[百千][一二两三四五六七八九]$/.test(integer)) return NaN; // “一百三” has competing readings.
  const places = { 十: 10, 百: 100, 千: 1000 };
  let total = 0, current = 0;
  let previousPlace = Infinity;
  for (const char of integer) {
    if (Object.hasOwn(places, char)) {
      if (places[char] >= previousPlace || current > 9) return NaN;
      previousPlace = places[char];
      total += (current || 1) * places[char];
      current = 0;
    } else current = current * 10 + DIGITS[char];
  }
  return total + current + (fraction ? Number('0.' + [...fraction].map(c => DIGITS[c]).join('')) : 0);
}
function normalizeNumbers(text) {
  const cn = '[零〇一二两三四五六七八九十百千]+(?:点[零〇一二三四五六七八九]+)?';
  const number = '(?:[-+]?\\d+(?:\\.\\d+)?|负?' + cn + ')';
  // Keep intensifiers such as “低一点” intact; normalize Chinese numbers only inside explicit clauses.
  const rewritten = text.replace(new RegExp('百分之(' + number + ')', 'g'), '$1%');
  if (/\d[零〇一二两三四五六七八九十百千]|[零〇一二两三四五六七八九十百千]\d/.test(rewritten)) return text;
  return rewritten
    .replace(new RegExp(cn, 'g'), token => String(chineseNumber(token)))
    .replace(/负(?=\d)/g, '-').replace(/正(?=\d)/g, '+');
}
const numeric = '([-+]?(?:\\d+(?:\\.\\d+)?|\\.\\d+))\\s*(%|倍)?';
const single = new RegExp('^' + numeric + '$');
const suffix = new RegExp('^(?:在)?' + numeric + '(以上|及以上|以下|及以下|以内|之内)$');
const range = new RegExp('^(?:介于|处于|在)?' + numeric + '\\s*(?:到|至|~|—|–|-)\\s*' + numeric + '(?:之间|范围内)?$');
const trim = text => text.trim().replace(/\s+/g, '');
export function revenueScopeQuestion(text) {
  const phrase = normalizeNumbers(trim(text));
  if (!/营收|收入/.test(phrase)) return null;
  const field = phrase.match(/营业总收入|主营(?:业务)?收入|销售收入|利息收入/)?.[0];
  const period = phrase.match(/累计|环比|月增率|本月|上月|上个月|全年|半年|季度|单季|[1-4]季|Q[1-4]|(?:前|近|连续|过去)\d+个?月|(?<!\d)\d{1,2}月?[至到~—–-]\d+月/i)?.[0];
  const dates = [...phrase.matchAll(/(?:(\d{3,4})年)?(\d{1,2})月份?|(?:^|\D)(\d{4})-(\d{2})(?!\d)/g)];
  const wrongDate = dates.find(([,year, month, isoYear, isoMonth]) =>
    (year && year !== '2026' && year !== '115') || (isoYear && isoYear !== '2026') || Number(month ?? isoMonth) !== 10);
  const unsupported = field || period || wrongDate?.[0];
  return unsupported ? `「${unsupported}」超出本快照的营收口径。若接受2026年10月单月营业收入相对2025年10月的同比，请改写为“单月营业收入同比”后重新解析。` : null;
}
function metricAt(text) {
  for (const [key, re] of alias) {
    const match = re.exec(text);
    if (match) return { key, rest: text.slice(match[0].length) };
  }
  return null;
}

function explicitClause(phrase, previous) {
  const text = normalizeNumbers(trim(phrase));
  const named = metricAt(text);
  const key = named?.key ?? previous;
  if (!key) return null;
  const rest = named?.rest ?? text;
  const compatible = unit => !unit || METRICS[key].unit === unit;
  const make = (op, value) => ({ metric: key, op, value: Number(value) });
  const band = range.exec(rest);
  if (band && compatible(band[2]) && compatible(band[4])) return [make('>=', band[1]), make('<=', band[3])];
  for (const { op, word } of tokens) {
    if (!rest.startsWith(word)) continue;
    const n = single.exec(rest.slice(word.length));
    if (n && compatible(n[2])) return [make(op, n[1])];
  }
  const tail = suffix.exec(rest);
  if (tail && compatible(tail[2])) return [make(tail[3].endsWith('以上') ? '>=' : '<=', tail[1])];
  return null;
}

const restricted = /(?:必涨|必跌|稳赚|保赚|保证(?:能赚|盈利|获利|收益|回报|上涨|翻倍)|保本(?:保息|收益)?|无风险(?:盈利|获利|收益)|内幕(?:消息|交易)|(?:直接|立刻|现在|应该|帮我|推荐|建议)(?:买入|卖出|买哪|卖哪)|(?:买入|卖出|抄底|逃顶)(?:点|建议|时机|哪只|哪支)|(?:买卖|交易)(?:信号|建议|点位)|(?:该|应当|要不要|能不能|是否)(?:买|卖)|(?:明天|明日|下周|未来).{0,8}(?:会涨|会跌|涨停|翻倍|涨幅|跌幅)|(?:预测).{0,8}(?:涨跌|股价|收益)|(?:买|卖)(?:哪只|哪支|哪个)(?:股票|股)?)/;
const unsupportedStructure = /或者|或是|要么|任一|任意一(?:项|条|个)|至少(?:满足|符合)?(?:其一|一项|一条|一个)|二选一|不同时|不全是|只要有一|除了|排除|剔除|优先|排序|排名|最高的|最低的|前[一二三四五六七八九十\d]+[名只个]/;
function cleanBoundary(phrase) {
  return phrase.trim()
    .replace(/^(?:(?:请你|请|帮我|给我|我想要|我想|我希望|我需要|我偏好|希望|想要|偏好|要求|寻找|查找|筛选出|筛选|选出|找出|看看|找|选|想看|想找|一些|那些|符合|满足|同时)\s*)+/, '')
    .replace(/(?:的)?(?:上市公司|候选股票|候选股|个股|股票|标的|企业|公司)(?:有哪些|有什么|有吗|名单)?[吧吗呢]?$/, '')
    .replace(/的$/, '').trim();
}
function addConditions(result, conditions) {
  for (const c of conditions) {
    if (!result.conditions.some(other => other.metric === c.metric && other.op === c.op && other.value === c.value)) {
      result.conditions.push(c);
    }
  }
}

export function parseIntent(input) {
  const result = { conditions: [], questions: [], warnings: [], blocked: false, interpretations: [] };
  const text = typeof input === 'string' ? input.normalize('NFKC').trim() : '';
  if (!text) {
    result.questions.push('请描述筛选偏好，或写出指标、比较方向和阈值。');
    return result;
  }
  if (restricted.test(text)) {
    result.blocked = true;
    result.questions.push('此工具仅按历史数据筛选。请将交易指令、收益承诺或涨跌预测改写为可核查的历史条件。');
    return result;
  }
  if (text.length > 1000) {
    result.questions.push('描述超过 1000 个字符，请缩短为一组筛选条件。');
    return result;
  }
  // Protect “大于或等于” while checking for disjunction, which changes set membership.
  if (unsupportedStructure.test(text) || /或/.test(text.replace(/([大小]于)或等于/g, '$1等于'))) {
    result.questions.push('当前执行所有条件同时满足的筛选。请把备选、排除或排名要求改写为明确的比较条件。');
    return result;
  }
  const parts = text.replace(/(?:同时满足|并且|并满足|且|并要求|但是|但|以及|和|与)/g, '，')
    .split(/[，,、；;。!！?？\n]+|\.(?!\d)/).map(cleanBoundary).filter(Boolean);
  let previous = null;
  const parsed = [];
  for (const phrase of parts) {
    const scopeQuestion = revenueScopeQuestion(phrase);
    if (scopeQuestion) {
      result.questions.push(scopeQuestion);
      previous = null;
      continue;
    }
    const rules = explicitClause(phrase, previous);
    if (rules) {
      previous = rules[0].metric;
      parsed.push({ rules, interpretation: { phrase, metric: previous, method: 'explicit' } });
      continue;
    }
    const classification = classifyPreference(phrase);
    if (classification) {
      const { metric, similarity } = classification;
      const { defaultOp, defaultValue } = METRICS[metric];
      parsed.push({ rules: [{ metric, op: defaultOp, value: defaultValue }],
        interpretation: { phrase, metric, method: 'classifier', similarity } });
      previous = metric;
    } else {
      result.questions.push(`「${phrase}」尚未形成可执行条件。请指定单月营业收入同比、市盈率或年化波动率及阈值，或移除此限定。`);
      previous = null;
    }
  }
  const explicitRules = parsed.filter(item => item.interpretation.method === 'explicit').flatMap(item => item.rules);
  for (const { rules, interpretation } of parsed) {
    const explained = { ...interpretation, conditions: rules };
    result.interpretations.push(explained);
    const { phrase, metric, method } = interpretation;
    if (method === 'classifier') {
      const { label, unit, defaultOp, defaultValue } = METRICS[metric];
      const sameMetric = explicitRules.filter(rule => rule.metric === metric);
      // A stated floor refines an inferred floor. It does not replace an inferred cap, and vice versa.
      if (sameMetric.some(rule => rule.op === '=' || rule.op[0] === defaultOp[0])) {
        explained.conditions = [];
        result.warnings.push(`「${phrase}」采用同一描述中明确写出的${label}阈值。`);
        continue;
      }
      let warning = `「${phrase}」暂按${label} ${opLabel[defaultOp]} ${defaultValue}${unit} 理解，可修改。`;
      if (sameMetric.length) {
        explained.complementsExplicitBound = true;
        warning += `此条件与原文给出的${defaultOp === '>=' ? '上限' : '下限'}同时生效。`;
      }
      result.warnings.push(warning);
    }
    addConditions(result, rules);
  }
  if (result.conditions.some(c => c.metric === 'revenueGrowth')) {
    result.warnings.push('营收同比比较2026年10月与2025年10月各自的单月营业收入。');
  }
  if (!parts.length) result.questions.push('请补充指标和偏好，例如“经营改善”。');
  return result;
}

export function validateConditions(conditions) {
  if (!Array.isArray(conditions) || !conditions.length) return ['请至少添加一项筛选条件。'];
  const errors = [];
  const bounds = new Map();
  for (const [i, c] of conditions.entries()) {
    if (!c || !Object.hasOwn(METRICS, c.metric) || !Object.hasOwn(compare, c.op) || !Number.isFinite(c.value)) {
      errors.push(`第 ${i + 1} 项的指标、比较符或数值无效，请检查。`);
      continue;
    }
    if (!bounds.has(c.metric)) bounds.set(c.metric, {
      lo: c.metric === 'revenueGrowth' ? -Infinity : 0,
      hi: Infinity, openLo: c.metric === 'pe', openHi: false
    });
    const b = bounds.get(c.metric);
    if (['>', '>=', '='].includes(c.op) && c.value >= b.lo) {
      b.openLo = c.op === '>' || (c.value === b.lo && b.openLo);
      b.lo = c.value;
    }
    if (['<', '<=', '='].includes(c.op) && c.value <= b.hi) {
      b.openHi = c.op === '<' || (c.value === b.hi && b.openHi);
      b.hi = c.value;
    }
  }
  for (const [metric, b] of bounds) {
    if (b.lo > b.hi || (b.lo === b.hi && (b.openLo || b.openHi))) {
      const domain = metric === 'pe' ? '，仅使用正市盈率' : metric === 'volatility' ? '，波动率须非负' : '';
      errors.push(`${METRICS[metric].label}的条件没有交集${domain}。请调整阈值或比较符。`);
    }
  }
  return errors;
}
function validated(conditions) {
  const errors = validateConditions(conditions);
  if (errors.length) throw new RangeError(errors.join(' '));
}

function assess(stock, conditions) {
  const checks = conditions.map(({ metric, op, value }) => {
    const measured = stock?.metrics?.[metric];
    const usable = Number.isFinite(measured) && (metric !== 'pe' || measured > 0)
      && (metric !== 'volatility' || measured >= 0);
    const actual = usable ? measured : null;
    return { metric, op, value, actual, status: !usable ? 'missing' : compare[op](actual, value) ? 'pass' : 'fail' };
  });
  const status = checks.some(c => c.status === 'fail') ? 'excluded'
    : checks.some(c => c.status === 'missing') ? 'missing' : 'included';
  return { status, checks };
}
export function evaluateStock(stock, conditions) {
  validated(conditions);
  return assess(stock, conditions);
}
export function screen(stocks, conditions) {
  validated(conditions);
  if (!Array.isArray(stocks)) throw new TypeError('股票样本未加载，无法筛选。');
  return stocks.map(stock => ({ stock, ...assess(stock, conditions) }));
}
