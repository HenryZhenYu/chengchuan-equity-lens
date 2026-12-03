// Labelled examples for a local, supervised nearest-prototype intent classifier.
// These describe the direction of a preference. Numeric thresholds live in the engine.
export const TRAINING_EXAMPLES = {
  revenueGrowth: [
    '经营改善', '业务经营在好转', '公司经营状况向好', '营收增长', '收入有所增长',
    '营业收入有所增加', '营收有提升', '营收在回暖', '公司业务有增长',
    '月营收有所上升', '收入增长较快', '成长性较好', '营收增速不错', '公司经营变好'
  ],
  pe: [
    '估值合理', '估值比较低', '估值别太贵', '估值不高', '估值适中',
    '市盈率偏低', '市盈率不要太高', '市盈率合理', '价格相对盈利便宜',
    '估值比较便宜', '估值有吸引力', '估值水平合适', '低市盈率', '低估值'
  ],
  volatility: [
    '走势相对稳定', '股价波动小', '价格波动较低', '走势稳健', '股价平稳',
    '走势比较平稳', '股价起伏小', '价格不要大起大落', '波动控制得低',
    '近期走势平稳', '走势别太颠簸', '波动率较低', '低波动', '波动小一点'
  ]
};

const labels = Object.keys(TRAINING_EXAMPLES);
function grams(text) {
  const chars = Array.from(text.toLowerCase().replace(/\s/g, ''));
  const features = new Map();
  for (let size = 1; size <= 3; size += 1) {
    for (let i = 0; i <= chars.length - size; i += 1) {
      const key = chars.slice(i, i + size).join('');
      features.set(key, (features.get(key) ?? 0) + 1);
    }
  }
  return features;
}

const entries = labels.flatMap(label =>
  TRAINING_EXAMPLES[label].map(example => ({ label, features: grams(example) })));
const frequency = new Map();
for (const { features } of entries) {
  for (const term of features.keys()) frequency.set(term, (frequency.get(term) ?? 0) + 1);
}
function vector(features) {
  const weighted = new Map();
  let normSquared = 0;
  for (const [term, count] of features) {
    const idf = Math.log((1 + entries.length) / (1 + (frequency.get(term) ?? 0))) + 1;
    const weight = (1 + Math.log(count)) * idf;
    weighted.set(term, weight);
    normSquared += weight * weight;
  }
  const norm = Math.sqrt(normSquared) || 1;
  for (const [term, weight] of weighted) weighted.set(term, weight / norm);
  return weighted;
}
const examples = entries.map(({ label, features }) => ({ label, weights: vector(features) }));

// Require a supported preference direction even when the metric name is a strong match.
const directions = {
  revenueGrowth: /改善|变好|好转|转好|向好|增长|增加|上升|回暖|提升|提高|增速|成长|攀升/,
  pe: /合理|便宜|适中|合适|吸引力|不高|低|别太贵|不要太高|不贵/,
  volatility: /稳定|平稳|稳健|较稳|更稳|稳一些|小|低|不大|不要大起大落|别太颠簸/
};
// Novel words may be intensifiers. Unknown subjects, horizons, exclusions or metrics need clarification.
const neutralWords = /比较|相对|稍微|更加|更为|有些|有所|一些|一点|一些些|一点点|较为|较|偏|很|仍然|整体|表现|看起来|显得|尽量|的|些|在|希望|水平/g;
const vocabulary = Object.fromEntries(labels.map(label =>
  [label, new Set(TRAINING_EXAMPLES[label].join(''))]));

export function classifyPreference(phrase) {
  if (!phrase || phrase.length > 32) return null;
  const polarity = phrase.replace(/不要大起大落|别太颠簸|不要太高|别太贵|不贵|估值不高|波动不大|起伏不大/g, '');
  if (/不|别|无|非|除|拒绝|下降|走弱|恶化|下滑|下跌|增速.{0,2}(?:提高|提升|加快)|连续|持续|逐年|逐季/.test(polarity)) return null;
  const weights = vector(grams(phrase));
  // Score with the mean of the two nearest examples per label. Similarities are not probabilities.
  const scored = labels.map(label => {
    const similarities = examples.filter(example => example.label === label).map(example => {
      let dot = 0;
      for (const [term, weight] of weights) dot += weight * (example.weights.get(term) ?? 0);
      return dot;
    }).sort((a, b) => b - a);
    return { metric: label, similarity: (similarities[0] + similarities[1]) / 2 };
  }).sort((a, b) => b.similarity - a.similarity);
  const best = scored[0];
  if (best.similarity < 0.24 || best.similarity - scored[1].similarity < 0.13) return null;
  if (!directions[best.metric].test(phrase)) return null;
  const core = phrase.replace(neutralWords, '');
  if ([...core].some(char => !vocabulary[best.metric].has(char))) return null;
  return best;
}
