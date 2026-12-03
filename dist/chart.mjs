const $ = id => document.getElementById(id);

export function drawPriceChart(stock) {
  const prices = stock?.prices ?? [];
  const chart = $('chart');
  $('chart-stock').value = stock?.code ?? '';
  $('chart-title').textContent = stock ? `${stock.name} · 收盘价` : '收盘价';
  if (prices.length < 2) {
    chart.textContent = '价格序列不足';
    $('chart-meta').textContent = '';
    $('chart-latest').textContent = '—';
    $('chart-change').textContent = '';
    return;
  }

  const last = prices.length - 1;
  const min = Math.min(...prices), max = Math.max(...prices);
  const change = (prices[last] / prices[0] - 1) * 100;
  $('chart-change').textContent = `区间变动 ${change > 0 ? '+' : ''}${change.toFixed(2)}%`;
  const x = i => 4 + 292 * i / last;
  const y = price => max === min ? 36 : 64 - 54 * (price - min) / (max - min);
  const line = prices.map((price,i) => `${i ? 'L' : 'M'}${x(i).toFixed(2)},${y(price).toFixed(2)}`).join(' ');
  chart.innerHTML = `<svg viewBox="0 0 300 72" preserveAspectRatio="none" role="slider" tabindex="0" aria-label="逐日收盘价，用左右方向键查看" aria-valuemin="1" aria-valuemax="${prices.length}">
    <defs><linearGradient id="chart-fill" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#65dbb6" stop-opacity=".30"/><stop offset="1" stop-color="#65dbb6" stop-opacity=".01"/></linearGradient></defs>
    <path d="M0 12H300 M0 36H300 M0 60H300" stroke="#fff" opacity=".14" stroke-dasharray="3 4"/>
    <path d="${line} L296,72 L4,72 Z" fill="url(#chart-fill)"/>
    <path d="${line}" fill="none" stroke="#76e6bd" stroke-width="2.5" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>
    <line class="chart-guide" y1="3" y2="70" stroke="#a3f3d8" stroke-dasharray="2 3" opacity=".64"/>
    <circle class="chart-point" r="3" fill="#bdf6d5"/>
  </svg><div class="chart-dates"><span></span><span></span></div>`;
  const dates = chart.querySelector('.chart-dates');
  dates.firstElementChild.textContent = stock.priceDates[0];
  dates.lastElementChild.textContent = stock.priceDates[last];

  const svg = chart.querySelector('svg');
  const point = svg.querySelector('.chart-point'), guide = svg.querySelector('.chart-guide');
  let index;
  function showDay(day) {
    index = Math.max(0, Math.min(last, day));
    const position = x(index).toFixed(2);
    point.setAttribute('cx', position);
    point.setAttribute('cy', y(prices[index]).toFixed(2));
    guide.setAttribute('x1', position);
    guide.setAttribute('x2', position);
    const price = prices[index].toFixed(2);
    $('chart-latest').textContent = `NT$${price}`;
    $('chart-meta').textContent = `${stock.priceDates[index]} 收盘 · 区间 ${min.toFixed(2)}–${max.toFixed(2)} 新台币`;
    svg.setAttribute('aria-valuenow', String(index+1));
    svg.setAttribute('aria-valuetext', `${stock.priceDates[index]}，收盘 ${price} 新台币`);
  }
  function selectAt(event) {
    const bounds = svg.getBoundingClientRect();
    const chartX = 300 * (event.clientX - bounds.left) / bounds.width;
    showDay(Math.round(last * (chartX - 4) / 292));
  }
  svg.onpointermove = selectAt;
  svg.onpointerdown = selectAt;
  svg.onpointerleave = event => { if (event.pointerType === 'mouse') showDay(last); };
  svg.onkeydown = event => {
    const days = {ArrowLeft:index-1, ArrowRight:index+1, Home:0, End:last};
    if (!Object.hasOwn(days, event.key)) return;
    event.preventDefault();
    showDay(days[event.key]);
  };
  showDay(last);
}
