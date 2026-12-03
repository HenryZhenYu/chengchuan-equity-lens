import { drawPriceChart } from './chart.mjs';
import { METRICS, parseIntent, revenueScopeQuestion, validateConditions, screen } from './engine.mjs';
import { metricKeys, loadSnapshot, sourceLink, membershipChange } from './snapshot.mjs';

const $ = id => document.getElementById(id);
const html = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));
const copy = conditions => conditions.map(({metric, op, value}) => ({metric, op, value}));
const operators = {'>=':'≥', '<=':'≤', '>':'>', '<':'<', '=':'='};
const groups = {included:'入选', excluded:'排除', missing:'待核实'};
const compactMetricNames = {revenueGrowth:'月营收同比', pe:'市盈率 TTM', volatility:'20日年化波动率'};
const defaultFor = metric => ({metric, op:METRICS[metric].defaultOp, value:METRICS[metric].defaultValue});
const storeKey = 'chengchuan.twse.strategies.v1';
const wideWorkspace = matchMedia('(min-width: 961px)');
const embeddedSnapshot = document.getElementById('embedded-snapshot');
const snapshotUrl = embeddedSnapshot
  ? URL.createObjectURL(new Blob([embeddedSnapshot.textContent], {type:'application/json'}))
  : './data/snapshot.json';
let dataset, loadError = '', draft = [], applied = null, rows = [], tab = 'included';
let lastChange = null, parsedText = '', parsed = null, selectedCode = null;
const description = c => `${METRICS[c.metric].label} ${operators[c.op]} ${c.value}${METRICS[c.metric].unit}`;
const dateLabel = date => String(date || '未提供');
function toast(message) {
  let el = $('feedback');
  if (!el) {
    el = document.createElement('div');
    el.id = 'feedback'; el.setAttribute('role', 'status');
    document.body.append(el);
  }
  el.textContent = message; el.hidden = false;
  clearTimeout(toast.timer); toast.timer = setTimeout(() => { el.hidden = true; }, 3600);
}
function showDialog(id, title, body) {
  const dialog = $(id);
  dialog.innerHTML = `<div class="dialog-head"><h2 id="${id}-title">${html(title)}</h2><button type="button" class="dialog-close" aria-label="关闭">×</button></div><div class="dialog-body">${body}</div>`;
  dialog.setAttribute('aria-labelledby', id + '-title');
  dialog.querySelector('.dialog-close').onclick = () => dialog.close();
  if (!dialog.open) dialog.showModal();
  return dialog;
}
function draftErrors() {
  if (loadError) return [loadError];
  if (!dataset) return ['正在读取数据快照。'];
  if ($('intent').value.trim() !== parsedText) return ['意图已修改，解析后可执行。'];
  if (parsed?.blocked) return ['请改写为历史数据筛选条件。'];
  if (parsed?.questions?.length) return parsed.questions;
  return validateConditions(draft);
}
function isDirty() {
  return !applied || JSON.stringify(copy(draft)) !== JSON.stringify(applied.conditions) || parsedText !== applied.text || $('intent').value.trim() !== parsedText;
}
function conditionOrigin(condition, interpretation) {
  const matches = (interpretation.interpretations || []).filter(item =>
    item.conditions?.some(c => c.metric === condition.metric && c.op === condition.op && c.value === condition.value)
  );
  return matches.length ? matches.map(item => item.phrase).join('、') : '手动条件';
}
function renderDraft() {
  renderConditions();
  renderParseMessage();
  updateControls();
}
function renderConditions() {
  const options = (obj, val) => Object.entries(obj).map(([key, label]) => `<option value="${html(key)}" ${key === val ? 'selected' : ''}>${html(label)}</option>`).join('');
  const metricNames = Object.fromEntries(metricKeys.map(key => [key, METRICS[key].label]));
  $('conditions').innerHTML = draft.map((c, i) => `<div class="condition-row" data-i="${i}">
    <select data-field="metric" aria-label="条件 ${i+1} 的指标">${options(metricNames,c.metric)}</select>
    <select data-field="op" aria-label="条件 ${i+1} 的比较符">${options(operators,c.op)}</select>
    <label class="value-field"><input data-field="value" type="number" step="any" value="${html(c.value)}" aria-label="条件 ${i+1} 的阈值"><span>${html(METRICS[c.metric].unit)}</span></label>
    <button type="button" class="remove-condition" data-remove="${i}" title="移除此条件" aria-label="移除条件 ${i+1}">×</button>
    <span class="condition-origin" title="${html(c.origin)}">${html(c.origin)}</span></div>`).join('') ||
    '<div class="empty-note">可添加指标，或先解析上方意图。</div>';
  $('condition-count').textContent = String(draft.length);
}
function renderParseMessage() {
  const target = $('parse-message');
  const stale = $('intent').value.trim() !== parsedText;
  if (stale) { target.textContent = '意图已修改，等待重新解析。'; return; }
  if (!parsed) { target.textContent = ''; return; }
  const problems = [...(parsed.questions || [])];
  const warningList = parsed.warnings || [];
  if (parsed.blocked && !problems.length) problems.push('仅支持根据已披露数据筛选。请改写意图。');
  const clarify = problems.length && !parsed.blocked && draft.length && !validateConditions(draft).length;
  target.innerHTML = (problems.length ? `<p class="message-warn">${problems.map(html).join(' ')}</p>` : '') +
    (clarify ? `<button type="button" class="text-action" id="keep-recognized">确认仅使用下列 ${draft.length} 项条件</button>` : '') +
    (warningList.length ? `<details><summary>${draft.length ? '原句的解析口径与假设' : '解析说明'}</summary><ul>${warningList.map(w=>`<li>${html(w)}</li>`).join('')}</ul></details>` : '') +
    (!problems.length && !warningList.length ? '已识别明确条件，可在下方编辑。' : '');
  if (clarify) $('keep-recognized').onclick = () => {
    $('intent').value = draft.map(description).join('，');
    parseEditor();
  };
}
function impactText(diff) {
  const names = stocks => stocks.map(s=>s.name).join('、');
  return `<strong>${diff.before} → ${diff.after} 只入选</strong>　${diff.added.length ? `新增 ${html(names(diff.added))}` : '无新增'}${diff.removed.length ? `　移出 ${html(names(diff.removed))}` : '　无移出'}`;
}
function updateControls() {
  const errors = draftErrors();
  const dirty = isDirty();
  const previewPending = applied && (dirty || errors.length);
  $('strategy-preview').textContent = $('intent').value.trim() || '输入你的选股意图';
  $('result-count').textContent = previewPending ? '上次执行结果' : '';
  $('run').disabled = !!errors.length;
  $('save').disabled = !applied || dirty || !!errors.length;
  const box = $('impact');
  if (errors.length) {
    box.innerHTML = `<span class="message-warn">${html(errors.join(' '))}</span>${applied ? '　当前结果仍对应上次执行。' : ''}`;
  } else if (applied && dirty) {
    box.innerHTML = '修改预览　' + impactText(membershipChange(rows, screen(dataset.stocks, draft))) + '　执行后更新结果。';
  } else if (lastChange) {
    box.innerHTML = '本次执行　' + impactText(lastChange);
  } else {
    box.textContent = '调整阈值可预览名单变化。';
  }
  if (previewPending) {
    box.insertAdjacentHTML('beforeend', ' <button class="reset-draft" type="button" data-reset>撤销未执行的修改</button>');
  }
}
function parseEditor() {
  parsedText = $('intent').value.trim();
  parsed = parseIntent(parsedText);
  draft = parsed.conditions.map(c => ({...c, origin:conditionOrigin(c,parsed)}));
  renderDraft();
}
function run(initial = false) {
  if (draftErrors().length) { updateControls(); return; }
  const next = screen(dataset.stocks, draft);
  lastChange = applied ? membershipChange(rows, next) : null;
  applied = {text:parsedText, conditions:copy(draft), parsed, origins:draft.map(c=>c.origin)};
  rows = next; tab = 'included';
  selectedCode = rows.find(r=>r.status==='included')?.stock.code ?? null;
  renderResults(); renderChart(); updateControls();
  if (!initial) {
    if (!wideWorkspace.matches) {
      $('strategy-editor').open = false;
      $('screen-results').focus();
    }
    toast(`已执行 ${draft.length} 项条件，${rows.filter(r=>r.status==='included').length} 只入选。`);
  }
}
// A boundary such as 7.26% must not appear equal to an actual 7.261379% that passed a strict comparison.
function measuredValue(actual, checks) {
  if (!Number.isFinite(actual)) return '缺失';
  for (let digits = 2; digits <= 12; digits++) {
    const rounded = Number(actual.toFixed(digits));
    if (checks.every(c => Math.sign(rounded-c.value) === Math.sign(actual-c.value))) {
      return rounded.toLocaleString('zh-CN', {maximumFractionDigits:digits});
    }
  }
  return String(actual);
}
function metricCell(stock, checks, key) {
  const tested = checks.filter(c=>c.metric===key);
  const failures = tested.filter(c=>c.status==='fail');
  const missing = tested.some(c=>c.status==='missing');
  const state = failures.length ? 'fail' : missing ? 'missing' : '';
  const reason = failures.length
    ? '未满足 ' + failures.map(c=>operators[c.op]+' '+c.value+METRICS[key].unit).join('、')
    : missing ? '无法判定' : '';
  const value = stock.metrics[key];
  return `<td class="numeric metric-outcome ${state}" data-label="${compactMetricNames[key]}"><span class="metric-value" data-unit="${value == null ? '' : html(METRICS[key].unit)}">${html(measuredValue(value, tested))}</span>${reason ? `<small class="reason-text">${html(reason)}</small>` : ''}</td>`;
}
function renderResults() {
  const n = {included:0, excluded:0, missing:0};
  for (const row of rows) n[row.status]++;
  $('result-tabs').innerHTML = Object.entries(groups).map(([key,label])=>`<button type="button" data-tab="${key}" class="${tab===key?'active':''}" aria-pressed="${tab===key}">${label} <span>${n[key]}</span></button>`).join('');
  const visible = rows.filter(r=>r.status === tab);
  if (!visible.length) {
    $('results').innerHTML = `<div class="empty-note">本次筛选没有${groups[tab]}股票。${tab==='included'?'可查看排除依据，或调整上方阈值。':''}</div>`;
    return;
  }
  const metricHeaders = metricKeys.map(k=>`<th scope="col">${html(METRICS[k].label)} <small>(${html(METRICS[k].unit)})</small></th>`).join('');
  $('results').innerHTML = `<table><thead><tr><th scope="col">股票 / 代码</th>${metricHeaders}<th scope="col">判定依据</th></tr></thead><tbody>${visible.map(({stock,checks})=>{
    const passed = checks.filter(c=>c.status==='pass').length;
    const selected = stock.code === selectedCode;
    return `<tr class="${selected?'selected-stock':''}"><td><button type="button" class="stock-select" data-select-stock="${html(stock.code)}" aria-label="查看${html(stock.name)}的走势与指标" aria-pressed="${selected}"><strong>${html(stock.name)}</strong><small class="ticker">${html(stock.code)} · ${html(stock.sector)}</small></button></td>${metricKeys.map(key=>metricCell(stock,checks,key)).join('')}<td><button type="button" data-detail="${html(stock.code)}" class="detail-link" aria-label="查看${html(stock.name)}判定依据">${passed}/${checks.length} 通过</button></td></tr>`;
  }).join('')}</tbody></table>`;
}
function renderChart() {
  const stock = dataset?.stocks.find(item => item.code === selectedCode);
  const row = rows.find(item => item.stock.code === selectedCode);
  drawPriceChart(stock);
  $('inspect-stock').disabled = !row;
  $('stock-checks').innerHTML = stock ? `<dl class="stock-facts">${metricKeys.map(key => {
    const checks = row?.checks.filter(c => c.metric === key) || [];
    const value = stock.metrics[key];
    const status = checks.some(c => c.status==='fail') ? 'fail' : checks.some(c => c.status==='missing') ? 'missing' : checks.length ? 'pass' : '';
    const label = {fail:'未满足', missing:'缺数据', pass:'满足'}[status];
    const target = checks.map(c => operators[c.op] + ' ' + c.value + METRICS[key].unit).join('、');
    return `<div><dt>${html(METRICS[key].label)}</dt><dd>${html(measuredValue(value,checks))}${value == null ? '' : `<span>${html(METRICS[key].unit)}</span>`}</dd><small class="fact-status ${status}">${label ? html(label+' '+target) : '未参与筛选'}</small></div>`;
  }).join('')}</dl>` : '';
  for (const button of $('results').querySelectorAll('[data-select-stock]')) {
    const active = button.dataset.selectStock === selectedCode;
    button.setAttribute('aria-pressed', String(active));
    button.closest('tr').classList.toggle('selected-stock', active);
  }
}
function selectStock(code, reveal = false) {
  const row = rows.find(item => item.stock.code === code);
  selectedCode = code;
  if (row && tab !== row.status) {
    tab = row.status;
    renderResults();
  }
  renderChart();
  if (reveal && !wideWorkspace.matches) {
    $('chart-heading').focus({preventScroll:true});
    $('chart-heading').closest('section').scrollIntoView({block:'start'});
  }
}
function link(label, url) {
  const valid = sourceLink(url);
  return valid ? `<a href="${html(valid)}" target="_blank" rel="noopener noreferrer">${html(label)} ↗</a>` : '';
}
function revenueInputs(evidence) {
  if (!Number.isFinite(evidence.rawRevenueCurrent) || !Number.isFinite(evidence.rawRevenuePrior)) return '';
  const amount = v => v.toLocaleString('zh-CN');
  return `<p>当月 ${amount(evidence.rawRevenueCurrent)}、去年同月 ${amount(evidence.rawRevenuePrior)}（${html(evidence.revenueUnit)}）。</p>`;
}
function detail(code) {
  const row = rows.find(r=>r.stock.code===code);
  if (!row) return;
  const {stock,checks,status} = row;
  selectStock(code);
  const statusWords = {pass:'满足', fail:'未满足', missing:'缺数据'};
  const list = checks.map(check=>{
    const e = stock.evidence?.[check.metric] || {};
    const value = check.actual == null ? '缺失' : measuredValue(check.actual, [check]) + METRICS[check.metric].unit;
    const disclosure = e.publishedAt ? ' · 汇总表出表日 ' + html(e.publishedAt) : '';
    const raw = check.actual == null && Number.isFinite(e.rawValue) ? `　原始值 ${html(e.rawValue)}${html(METRICS[check.metric].unit)}` : '';
    return `<section class="evidence-row"><div class="evidence-heading"><h3>${html(description(check))}</h3><span class="flag ${check.status}">${statusWords[check.status]}</span></div><p>实际值 <strong>${html(value)}</strong>${raw}　·　${html(dateLabel(e.date))}${disclosure}</p><p>${html(e.note || dataset.methodology[check.metric])}</p>${check.metric==='revenueGrowth' ? revenueInputs(e) : ''}<p class="source-line">${html(e.field)}　${link('数据页面',e.url)}　${link('来源接口',e.rawUrl)}　${link('公司公告',e.filingUrl)}</p></section>`;
  }).join('');
  const failed = checks.filter(c=>c.status==='fail'), missing = checks.filter(c=>c.status==='missing');
  const explanation = status==='included' ? '所有已执行条件均满足。' : [...(failed.length?[`${failed.length} 项条件未满足。`]:[]),...(missing.length?[`${missing.length} 项缺少可比较数据。`]:[])].join('');
  const dataRows = stock.prices.map((v,i)=>`<tr><td>${html(stock.priceDates[i])}</td><td>${v.toFixed(2)}</td></tr>`).join('');
  showDialog('detail-dialog',stock.name+' · '+groups[status]+'依据',`<p class="detail-intro">${html(stock.code)} · ${html(stock.sector)} · 快照 ${html(dataset.asOf)}</p><p>${html(explanation)}</p>${list}<details class="raw-evidence"><summary>计算输入与原始数据</summary><pre>${html(JSON.stringify(stock.evidence,null,2))}</pre><table><thead><tr><th>交易日</th><th>收盘价（新台币元）</th></tr></thead><tbody>${dataRows}</tbody></table></details>`);
}
function dataInfo() {
  if (!dataset) {
    showDialog('data-dialog','数据说明',`<p>${html(loadError || '正在加载快照。')}</p>`); return;
  }
  const list = metricKeys.map(k=>`<section class="evidence-row"><h3>${html(METRICS[k].label)}（${html(METRICS[k].unit)}）</h3><p>${html(dataset.methodology[k])}</p></section>`).join('');
  const archive = embeddedSnapshot ? 'https://github.com/HenryZhenYu/chengchuan-equity-lens/blob/0590570bc1cbfae2cf48979477ea1865e91b1c44/dist/data/source-rows.json' : './data/source-rows.json';
  showDialog('data-dialog','数据与口径',`<p><strong>${html(dataset.universe)}</strong></p><p>${html(dataset.sourceLabel)} · ${html(dataset.asOf)} · ${dataset.stocks.length} 只固定样本。</p>${list}<p>所有已执行条件均满足才入选。存在明确失败项时列入排除，其余缺值的股票列为待核实。使用原始精度比较，接近阈值时会显示更多小数。</p><p>原始接口可能滚动更新。可打开本期归档核对取数当日的字段。</p><p><a href="${html(archive)}" target="_blank" rel="noopener">本期原始数据行 ↗</a>　<a href="${html(snapshotUrl)}" target="_blank" rel="noopener">完整筛选快照 ↗</a></p>`);
}
function readSaved() {
  const raw = localStorage.getItem(storeKey);
  if (!raw) return [];
  const list = JSON.parse(raw);
  if (!Array.isArray(list) || list.some(s=>!s || typeof s.name!=='string' || typeof s.id!=='string' || typeof s.text!=='string'||validateConditions(s.conditions).length)) throw new Error('保存的数据格式异常。');
  return list;
}
function restoreStrategy(saved) {
  const interpreted = parseIntent(saved.text);
  const questions = [];
  const scopeQuestion = revenueScopeQuestion(saved.text);
  if (scopeQuestion) questions.push(scopeQuestion);
  if (saved.ruleVersion !== 2) {
    for (const item of interpreted.interpretations) {
      if (!item.complementsExplicitBound) continue;
      const side = METRICS[item.metric].defaultOp[0];
      if (!saved.conditions.some(c=>c.metric===item.metric && (c.op==='=' || c.op[0]===side))) {
        questions.push(`旧策略缺少“${item.phrase}”对应的${side==='>'?'下限':'上限'}。可重新解析原句，或确认仅使用已保存的条件。`);
      }
    }
  }
  $('intent').value = parsedText = saved.text;
  parsed = {conditions:saved.conditions, questions, blocked:interpreted.blocked,
    warnings:['已载入保存时的条件。点击“解析意图”会根据原句重新生成。']};
  draft = copy(saved.conditions).map(c=>({...c, origin:'已保存条件'}));
  renderDraft();
}
function savedDialog(saveNew = false) {
  let list;
  try { list = readSaved(); }
  catch { showDialog('saved-dialog','我的策略','<p>浏览器存储不可读或策略记录损坏，无法打开或写入。</p>'); return; }
  if (saveNew && (!applied || isDirty() || draftErrors().length)) return;
  const body = saveNew ? `<form id="strategy-form"><label for="strategy-name">策略名称</label><input id="strategy-name" required maxlength="60" value="${html(applied.text.slice(0,40) || '我的策略')}"><p>${applied.conditions.map(c=>html(description(c))).join(' · ')}</p><button class="primary" type="submit">确认保存</button></form>` :
    (list.length ? `<div class="saved-list">${list.map((s,i)=>`<section class="evidence-row"><h3>${html(s.name)}</h3><p>${s.conditions.map(c=>html(description(c))).join(' · ')}</p><p>保存时快照 ${html(s.asOf)}</p><button type="button" data-restore="${i}">载入条件</button> <button type="button" data-delete="${i}">移除</button></section>`).join('')}</div>` : '<p>还没有保存的策略。执行筛选后，可在工作台保存当前条件。</p>');
  const dialog = showDialog('saved-dialog',saveNew?'保存当前策略':'我的策略',`<p class="detail-intro">策略保存在当前浏览器中。载入后可检查并重新执行。</p>${body}`);
  const form = dialog.querySelector('form');
  if (form) {
    const field = $('strategy-name'); field.maxLength=60; field.select();
    form.onsubmit = event=>{
      event.preventDefault();
      if (!field.value.trim()) { field.focus(); return; }
      try {
        const fresh = readSaved();
        fresh.unshift({id:crypto.randomUUID(),name:field.value.trim(),text:applied.text,conditions:copy(applied.conditions),asOf:dataset.asOf,ruleVersion:2});
        localStorage.setItem(storeKey,JSON.stringify(fresh));
        dialog.close(); toast('策略已保存至「我的策略」。');
      } catch { toast('浏览器未能保存策略，请检查存储权限或空间。'); }
    };
  }
  dialog.querySelectorAll('[data-restore]').forEach(b=>b.onclick=()=>{
    const s = list[Number(b.dataset.restore)];
    restoreStrategy(s);
    dialog.close();
    $('strategy-editor').open = true;
    $('workbench').scrollIntoView({block:'start'}); toast('条件已载入，可检查后执行。');
  });
  dialog.querySelectorAll('[data-delete]').forEach(b=>b.onclick=()=>{
    const id = list[Number(b.dataset.delete)].id;
    try { localStorage.setItem(storeKey,JSON.stringify(readSaved().filter(s=>s.id!==id))); savedDialog(); }
    catch { toast('浏览器未能移除策略。'); }
  });
}
function attach() {
  const editor = $('strategy-editor');
  editor.open = wideWorkspace.matches;
  wideWorkspace.addEventListener('change', event => { editor.open = event.matches; });
  $('chart-heading').tabIndex = -1;
  $('intent').oninput = ()=>{ renderParseMessage(); updateControls(); };
  $('parse').onclick=parseEditor;
  $('intent').onkeydown=event=>{ if (event.key==='Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); parseEditor(); } };
  document.querySelectorAll('[data-intent]').forEach(b=>b.onclick=()=>{ $('intent').value=b.dataset.intent; parseEditor(); });
  $('add-condition').onclick=()=>{
    const metric = metricKeys.find(k=>!draft.some(c=>c.metric===k)) || 'pe';
    draft.push({...defaultFor(metric), origin:'手动条件'});
    renderDraft();
    $('conditions').lastElementChild?.querySelector('select')?.focus();
  };
  $('conditions').addEventListener('click', event=>{
    const b = event.target.closest('[data-remove]');
    if (!b) return;
    draft.splice(Number(b.dataset.remove),1); renderDraft();
  });
  $('conditions').addEventListener('input', event=>{
    const el=event.target; const row=el.closest('[data-i]'); if (!row || !el.dataset.field) return;
    const i = Number(row.dataset.i), f = el.dataset.field;
    if (f==='metric') {
      draft[i] = {...defaultFor(el.value), origin:'手动调整'};
      renderConditions(); $('conditions').children[i].querySelector('select').focus();
    } else {
      draft[i][f] = f==='value' ? (Number.isFinite(el.valueAsNumber) ? el.valueAsNumber : null) : el.value;
      draft[i].origin = '手动调整';
      const origin = row.querySelector('.condition-origin');
      origin.textContent = origin.title = draft[i].origin;
    }
    if (parsed?.questions?.length) renderParseMessage();
    updateControls();
  });
  $('impact').onclick = event => {
    if (!event.target.closest('[data-reset]') || !applied) return;
    $('intent').value = parsedText = applied.text;
    parsed = applied.parsed;
    draft = copy(applied.conditions).map((c,i)=>({...c, origin:applied.origins[i]}));
    renderDraft();
    $('run').focus();
  };
  $('chart-stock').onchange = event => {
    selectStock(event.target.value);
    const list = $('results');
    const selected = list.querySelector('.selected-stock');
    if (!selected || list.scrollHeight <= list.clientHeight) return;
    const bounds = list.getBoundingClientRect(), row = selected.getBoundingClientRect();
    const headerHeight = list.querySelector('thead')?.getBoundingClientRect().height || 0;
    if (row.top < bounds.top+headerHeight) list.scrollTop += row.top-bounds.top-headerHeight;
    else if (row.bottom > bounds.bottom) list.scrollTop += row.bottom-bounds.bottom;
  };
  $('inspect-stock').onclick = () => detail(selectedCode);
  $('run').onclick=()=>run(); $('save').onclick=()=>savedDialog(true); $('saved-open').onclick=()=>savedDialog();
  $('data-open').onclick=dataInfo; $('data-open-nav').onclick=dataInfo;
  $('result-tabs').onclick = event => {
    const button = event.target.closest('[data-tab]');
    if (!button) return;
    tab = button.dataset.tab;
    const group = rows.filter(row => row.status === tab);
    selectedCode = group.find(row => row.stock.code === selectedCode)?.stock.code ?? group[0]?.stock.code ?? null;
    renderResults(); renderChart(); updateControls();
    $('result-tabs').querySelector('.active')?.focus();
  };
  $('results').onclick = event => {
    const select = event.target.closest('[data-select-stock]');
    if (select) { selectStock(select.dataset.selectStock, true); return; }
    const evidence = event.target.closest('[data-detail]');
    if (evidence) detail(evidence.dataset.detail);
  };
  document.querySelectorAll('dialog').forEach(d=>d.addEventListener('click', e=>{if(e.target===d){const r=d.getBoundingClientRect();if(e.clientX<r.left || e.clientX>r.right || e.clientY<r.top || e.clientY>r.bottom)d.close();}}));
}
async function start() {
  attach();
  parseEditor();
  const initialText = parsedText;
  const initialConditions = JSON.stringify(copy(draft));
  try {
    dataset = await loadSnapshot(snapshotUrl);
    $('as-of').textContent = dataset.asOf;
    $('universe').textContent = `台湾上市公司 · ${dataset.stocks.length} 只固定样本`;
    $('chart-stock').innerHTML = '<option value="" disabled>选择股票</option>' + dataset.stocks.map(s=>`<option value="${html(s.code)}">${html(s.code)} · ${html(s.name)}</option>`).join('');
    $('chart-stock').disabled = false;
    if ($('intent').value.trim() === initialText && parsedText === initialText &&
        JSON.stringify(copy(draft)) === initialConditions && !draftErrors().length) {
      run(true);
    } else {
      selectedCode = dataset.stocks[0].code;
      renderChart();
      $('results').innerHTML = '<div class="empty-note">快照已就绪，执行条件后显示名单。</div>';
      updateControls();
    }
  } catch (err) {
    loadError = '数据快照不可用。' + err.message;
    $('results').innerHTML='<div class="empty-note">无法生成筛选结果。<button id="retry" type="button">重新加载</button></div>';
    $('retry').onclick = ()=>location.reload();
    $('as-of').textContent = '不可用';
    $('chart-stock').disabled = true;
    $('chart-title').textContent = '价格数据不可用';
    updateControls();
  }
}
start();
