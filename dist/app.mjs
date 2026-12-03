import { METRICS, parseIntent, revenueScopeQuestion, validateConditions, screen } from './engine.mjs';
import { metricKeys, loadSnapshot, sourceLink, membershipChange } from './snapshot.mjs';

const $ = id => document.getElementById(id);
const html = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));
const copy = conditions => conditions.map(({metric, op, value}) => ({metric, op, value}));
const format = value => Number.isFinite(value) ? value.toLocaleString('zh-CN', {maximumFractionDigits:2}) : '缺失';
const operators = {'>=':'≥', '<=':'≤', '>':'>', '<':'<', '=':'='};
const groups = {included:'入选', excluded:'排除', missing:'待核实'};
const defaultFor = metric => ({metric, op:METRICS[metric].defaultOp, value:METRICS[metric].defaultValue});
const storeKey = 'chengchuan.twse.strategies.v1';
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
  return !applied || JSON.stringify(draft) !== JSON.stringify(applied.conditions) || parsedText !== applied.text || $('intent').value.trim() !== parsedText;
}
function renderConditions() {
  const options = (obj, val) => Object.entries(obj).map(([key, label]) => `<option value="${html(key)}" ${key === val ? 'selected' : ''}>${html(label)}</option>`).join('');
  const metricNames = Object.fromEntries(metricKeys.map(key => [key, METRICS[key].label]));
  $('conditions').innerHTML = draft.map((c, i) => `<div class="condition-row" data-i="${i}">
    <select data-field="metric" aria-label="条件 ${i+1} 的指标">${options(metricNames,c.metric)}</select>
    <select data-field="op" aria-label="条件 ${i+1} 的比较符">${options(operators,c.op)}</select>
    <label class="value-field"><input data-field="value" type="number" step="any" value="${html(c.value)}" aria-label="条件 ${i+1} 的阈值"><span>${html(METRICS[c.metric].unit)}</span></label>
    <button type="button" class="remove-condition" data-remove="${i}" title="移除此条件" aria-label="移除条件 ${i+1}">×</button></div>`).join('') ||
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
    (warningList.length ? `<details><summary>${draft.length ? '查看解析口径与假设' : '解析说明'}</summary><ul>${warningList.map(w=>`<li>${html(w)}</li>`).join('')}</ul></details>` : '') +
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
  const previewPending = applied && (isDirty() || errors.length);
  if (applied) $('result-count').textContent = previewPending ? '上次执行结果' : `共 ${rows.filter(r=>r.status===tab).length} 只`;
  $('run').disabled = !!errors.length;
  $('save').disabled = !applied || isDirty() || !!errors.length;
  const box = $('impact');
  if (errors.length) {
    box.innerHTML = `<span class="message-warn">${html(errors.join(' '))}</span>${applied ? '　当前结果仍对应上次执行。' : ''}`;
  } else if (applied && isDirty()) {
    box.innerHTML = '修改预览　' + impactText(membershipChange(rows, screen(dataset.stocks, draft))) + '　执行后更新结果。';
  } else if (lastChange) {
    box.innerHTML = '本次执行　' + impactText(lastChange);
  } else {
    box.textContent = '调整任一阈值，可预览新增和移出的股票。';
  }
}
function parseEditor() {
  parsedText = $('intent').value.trim();
  parsed = parseIntent(parsedText);
  draft = copy(parsed.conditions || []);
  renderConditions(); renderParseMessage(); updateControls();
}
function run(initial = false) {
  if (draftErrors().length) { updateControls(); return; }
  const next = screen(dataset.stocks, draft);
  lastChange = applied ? membershipChange(rows, next) : null;
  applied = {text:parsedText, conditions:copy(draft)};
  rows = next; tab = 'included';
  selectedCode = (rows.find(r=>r.status==='included') || rows[0])?.stock.code;
  renderResults(); renderChart(); updateControls();
  if (!initial) toast(`已执行 ${draft.length} 项条件，${rows.filter(r=>r.status==='included').length} 只入选。`);
}
function counts() {
  return Object.fromEntries(Object.keys(groups).map(key=>[key, rows.filter(r=>r.status===key).length]));
}
function renderResults() {
  const n = counts();
  $('summary-stats').innerHTML = [[dataset.stocks.length,'样本股票'],[n.included,'符合条件'],[n.excluded,'已排除'],[n.missing,'待核实']].map(([value,label])=>`<div class="stat"><span>${label}</span><strong>${value}</strong></div>`).join('');
  $('result-tabs').innerHTML = Object.entries(groups).map(([key,label])=>`<button type="button" data-tab="${key}" class="${tab===key?'active':''}" aria-pressed="${tab===key}">${label} <span>${n[key]}</span></button>`).join('');
  const visible = rows.filter(r=>r.status === tab);
  $('result-count').textContent = `共 ${visible.length} 只`;
  if (!visible.length) {
    $('results').innerHTML = `<div class="empty-note">本次筛选没有${groups[tab]}股票。${tab==='included'?'可查看排除依据，或调整上方阈值。':''}</div>`;
    return;
  }
  const metricHeaders = metricKeys.map(k=>`<th scope="col">${html(METRICS[k].label)} <small>(${html(METRICS[k].unit)})</small></th>`).join('');
  $('results').innerHTML = `<table><thead><tr><th scope="col">股票 / 代码</th>${metricHeaders}<th scope="col">判定依据</th></tr></thead><tbody>${visible.map(({stock,status,checks})=>{
    const passed = checks.filter(c=>c.status==='pass').length;
    return `<tr><td><strong>${html(stock.name)}</strong><small class="ticker">${html(stock.code)} · ${html(stock.sector)}</small></td>${metricKeys.map(k=>`<td class="numeric" data-label="${html(METRICS[k].label)}（${html(METRICS[k].unit)}）">${format(stock.metrics[k])}</td>`).join('')}<td><button type="button" data-detail="${html(stock.code)}" class="detail-link" aria-label="查看${html(stock.name)}判定依据">${passed}/${checks.length} 通过 <span aria-hidden="true">›</span></button></td></tr>`;
  }).join('')}</tbody></table>`;
}
function renderChart() {
  const stock = dataset?.stocks.find(s=>s.code===selectedCode);
  $('chart-title').textContent = stock ? stock.name + ' · 收盘走势' : '收盘走势';
  const prices = stock?.prices || [];
  if (prices.length < 2) {
    $('chart').textContent = '价格序列不足'; $('chart-meta').textContent = ''; $('chart-latest').textContent = '—'; return;
  }
  $('chart-latest').textContent = 'NT$' + prices.at(-1).toFixed(2);
  $('chart-meta').textContent = `${stock.code} · ${prices.length} 个收盘价 · 新台币`;
  const lo = Math.min(...prices), hi = Math.max(...prices);
  const x = i => 3 + 294*i/(prices.length-1);
  const y = p => hi===lo ? 38 : 62 - 54*(p-lo)/(hi-lo);
  const points = prices.map((p,i)=>`${x(i).toFixed(2)},${y(p).toFixed(2)}`);
  const curve = 'M' + points.join(' L');
  const start = stock.priceDates[0], end = stock.priceDates.at(-1);
  $('chart').innerHTML = `<svg viewBox="0 0 300 72" preserveAspectRatio="none" role="img" aria-label="${html(stock.name)}收盘价，最低${lo}元，最高${hi}元"><defs><linearGradient id="chart-fill" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#65dbb6" stop-opacity=".3"/><stop offset="1" stop-color="#65dbb6" stop-opacity=".01"/></linearGradient></defs>${[12,36,60].map(v=>`<path d="M0 ${v}H300" stroke="#fff" opacity=".12" stroke-dasharray="3 4"/>`).join('')}<path d="${curve} L297,72 L3,72 Z" fill="url(#chart-fill)"/><path d="${curve}" fill="none" stroke="#76e6bd" stroke-width="2.5" vector-effect="non-scaling-stroke" stroke-linejoin="round"/><circle cx="297" cy="${y(prices.at(-1))}" r="3" fill="#a3f3d8"/></svg><div class="chart-dates"><span>${html(start)}</span><span>${html(end)}</span></div>`;
}
function link(label, url) {
  const valid = sourceLink(url);
  return valid ? `<a href="${html(valid)}" target="_blank" rel="noopener noreferrer">${html(label)} ↗</a>` : '';
}
function detail(code) {
  const row = rows.find(r=>r.stock.code===code);
  if (!row) return;
  const {stock,checks,status} = row;
  selectedCode = code; renderChart();
  const statusWords = {pass:'满足', fail:'未满足', missing:'缺数据'};
  const list = checks.map(check=>{
    const e = stock.evidence?.[check.metric] || {};
    const value = check.actual == null ? '缺失' : format(check.actual) + METRICS[check.metric].unit;
    const disclosure = e.publishedAt ? ' · 汇总表出表日 ' + html(e.publishedAt) : '';
    const raw = check.actual == null && Number.isFinite(e.rawValue) ? `　原始值 ${html(e.rawValue)}${html(METRICS[check.metric].unit)}` : '';
    return `<section class="evidence-row"><div class="evidence-heading"><h3>${html(description(check))}</h3><span class="flag ${check.status}">${statusWords[check.status]}</span></div><p>实际值 <strong>${html(value)}</strong>${raw}　·　${html(dateLabel(e.date))}${disclosure}</p><p>${html(e.note || dataset.methodology[check.metric])}</p><p class="source-line">${html(e.field)}　${link('数据页面',e.url)}　${link('原始字段',e.rawUrl)}　${link('公司公告',e.filingUrl)}</p></section>`;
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
  showDialog('data-dialog','数据与口径',`<p><strong>${html(dataset.universe)}</strong></p><p>${html(dataset.sourceLabel)} · ${html(dataset.asOf)} · ${dataset.stocks.length} 只固定样本。结果仅反映本截面。</p>${list}<p>同一只股票须满足所有条件才入选。已有明确失败时列入排除，其余存在缺值的列为待核实。阈值与原始精度比较，表格保留至多两位小数。</p><p>本地轻量文本分类器将模糊表达映射为可编辑假设。筛选引擎只比较数据与阈值。逐股原始字段与来源可在判定依据中查看。</p><p><a href="${html(snapshotUrl)}" target="_blank" rel="noopener">查看完整数据快照 ↗</a></p>`);
}
function readSaved() {
  const raw = localStorage.getItem(storeKey);
  if (!raw) return [];
  const list = JSON.parse(raw);
  if (!Array.isArray(list) || list.some(s=>!s || typeof s.name!=='string' || typeof s.id!=='string' || typeof s.text!=='string'||validateConditions(s.conditions).length)) throw new Error('保存的数据格式异常。');
  return list;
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
        fresh.unshift({id:crypto.randomUUID(),name:field.value.trim(),text:applied.text,conditions:copy(applied.conditions),asOf:dataset.asOf});
        localStorage.setItem(storeKey,JSON.stringify(fresh));
        dialog.close(); toast('策略已保存至「我的策略」。');
      } catch { toast('浏览器未能保存策略，请检查存储权限或空间。'); }
    };
  }
  dialog.querySelectorAll('[data-restore]').forEach(b=>b.onclick=()=>{
    const s = list[Number(b.dataset.restore)];
    $('intent').value = parsedText = s.text;
    const scopeQuestion = revenueScopeQuestion(s.text);
    parsed = {conditions:s.conditions,questions:scopeQuestion ? [scopeQuestion] : [],warnings:['当前条件由已保存的策略恢复。若要根据原文本重新生成，可点击解析。'],blocked:false};
    draft = copy(s.conditions); renderConditions(); renderParseMessage(); updateControls(); dialog.close();
    $('workbench').scrollIntoView({block:'start'}); toast('条件已载入，可检查后执行。');
  });
  dialog.querySelectorAll('[data-delete]').forEach(b=>b.onclick=()=>{
    const id = list[Number(b.dataset.delete)].id;
    try { localStorage.setItem(storeKey,JSON.stringify(readSaved().filter(s=>s.id!==id))); savedDialog(); }
    catch { toast('浏览器未能移除策略。'); }
  });
}
function attach() {
  $('intent').oninput = ()=>{ renderParseMessage(); updateControls(); };
  $('parse').onclick=parseEditor;
  $('intent').onkeydown=event=>{ if (event.key==='Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); parseEditor(); } };
  document.querySelectorAll('[data-intent]').forEach(b=>b.onclick=()=>{ $('intent').value=b.dataset.intent; parseEditor(); });
  $('add-condition').onclick=()=>{
    const metric = metricKeys.find(k=>!draft.some(c=>c.metric===k)) || 'pe';
    draft.push(defaultFor(metric)); renderConditions(); updateControls();
    $('conditions').lastElementChild?.querySelector('select')?.focus();
  };
  $('conditions').addEventListener('click', event=>{
    const b = event.target.closest('[data-remove]');
    if (!b) return;
    draft.splice(Number(b.dataset.remove),1); renderConditions(); updateControls();
  });
  $('conditions').addEventListener('input', event=>{
    const el=event.target; const row=el.closest('[data-i]'); if (!row || !el.dataset.field) return;
    const i = Number(row.dataset.i), f = el.dataset.field;
    if (f==='metric') {
      draft[i] = defaultFor(el.value);
      renderConditions(); $('conditions').children[i].querySelector('select').focus();
    } else {
      draft[i][f] = f==='value' ? (Number.isFinite(el.valueAsNumber) ? el.valueAsNumber : null) : el.value;
    }
    updateControls();
  });
  $('run').onclick=()=>run(); $('save').onclick=()=>savedDialog(true); $('saved-open').onclick=()=>savedDialog();
  $('data-open').onclick=dataInfo; $('data-open-nav').onclick=dataInfo;
  $('result-tabs').onclick=event=>{ const b=event.target.closest('[data-tab]'); if(b){tab=b.dataset.tab;renderResults();updateControls();$('result-tabs').querySelector('.active')?.focus();} };
  $('results').onclick=event=>{ const b=event.target.closest('[data-detail]'); if(b) detail(b.dataset.detail); };
  document.querySelectorAll('dialog').forEach(d=>d.addEventListener('click', e=>{if(e.target===d){const r=d.getBoundingClientRect();if(e.clientX<r.left || e.clientX>r.right || e.clientY<r.top || e.clientY>r.bottom)d.close();}}));
}
async function start() {
  attach(); updateControls();
  try {
    dataset = await loadSnapshot(snapshotUrl);
    $('as-of').textContent = dataset.asOf; $('universe').textContent = dataset.universe;
    $('scope-meta').textContent = `${dataset.stocks.length} 只股票 · 固定历史样本`;
    $('intent').value='经营改善、估值合理、走势相对稳定';
    parseEditor(); run(true);
  } catch (err) {
    loadError = '数据快照不可用。' + err.message;
    $('results').innerHTML='<div class="empty-note">无法生成筛选结果。<button id="retry" type="button">重新加载</button></div>';
    $('retry').onclick = ()=>location.reload();
    $('as-of').textContent = '不可用'; updateControls();
  }
}
start();
