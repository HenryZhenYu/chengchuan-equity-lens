const $ = id => document.getElementById(id);
let resizeObserver;

export function drawPriceChart(stock) {
  resizeObserver?.disconnect();
  const prices = stock?.prices ?? [];
  const chart = $('chart');
  $('chart-stock').value = stock?.code ?? '';
  $('chart-title').textContent = stock ? stock.name : '未选择股票';
  if (prices.length < 2) {
    chart.textContent = stock ? '价格序列不足。' : '可切换名单，或选择一只股票查看。';
    $('chart-meta').textContent = '';
    $('chart-latest').textContent = '—';
    $('chart-change').textContent = '';
    delete $('chart-change').dataset.direction;
    return;
  }

  const last = prices.length - 1;
  const min = Math.min(...prices), max = Math.max(...prices);
  const change = (prices[last] / prices[0] - 1) * 100;
  $('chart-change').textContent = `区间变动 ${change > 0 ? '+' : ''}${change.toFixed(2)}%`;
  $('chart-change').dataset.direction = change > 0 ? 'up' : change < 0 ? 'down' : 'flat';
  chart.innerHTML = `<svg class="price-plot" role="slider" tabindex="0" aria-label="逐日收盘价，用左右方向键查看" aria-valuemin="1" aria-valuemax="${prices.length}">
    <defs><linearGradient id="chart-fill" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#438bf2" stop-opacity=".16"/><stop offset="1" stop-color="#438bf2" stop-opacity=".01"/></linearGradient></defs>
    <g class="price-axis"></g><path class="price-shade" fill="url(#chart-fill)"/>
    <path class="price-line" fill="none" stroke="#1966d2" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round"/>
    <line class="chart-guide" stroke="#89aadd" stroke-width="1" stroke-dasharray="3 4"/>
    <circle class="chart-point" r="4" fill="#176ad8" stroke="white" stroke-width="2"/>
  </svg><div class="chart-dates"><span></span><span></span><span></span></div>`;
  const dateLabels = chart.querySelector('.chart-dates').children;
  [0, Math.floor(last/2), last].forEach((day,i) => { dateLabels[i].textContent = stock.priceDates[day]; });

  const svg = chart.querySelector('svg');
  const point = svg.querySelector('.chart-point'), guide = svg.querySelector('.chart-guide');
  let index = last, plotWidth, top, bottom;
  const left = 6;
  const x = i => left + plotWidth * i / last;
  const y = price => min === max ? (top+bottom)/2 : top + (bottom-top) * (max-price) / (max-min);

  function showDay(day) {
    index = Math.max(0, Math.min(last, day));
    const position = x(index).toFixed(2);
    point.setAttribute('cx', position);
    point.setAttribute('cy', y(prices[index]).toFixed(2));
    guide.setAttribute('x1', position);
    guide.setAttribute('x2', position);
    const price = prices[index].toFixed(2);
    $('chart-latest').textContent = `NT$${price}`;
    $('chart-meta').textContent = `${stock.priceDates[index]} 收盘 · ${prices.length} 个交易日`;
    svg.setAttribute('aria-valuenow', String(index+1));
    svg.setAttribute('aria-valuetext', `${stock.priceDates[index]}，收盘 ${price} 新台币`);
  }
  function layout() {
    const width = Math.max(120, svg.clientWidth), height = Math.max(50, svg.clientHeight);
    const rightGutter = 12 + 7 * Math.max(min.toFixed(2).length, max.toFixed(2).length);
    plotWidth = Math.max(1, width - left - rightGutter);
    top = 10;
    bottom = height - 9;
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    const ticks = min === max ? [min] : [max, (max+min)/2, min];
    svg.querySelector('.price-axis').innerHTML = ticks.map(v => `<line x1="${left}" x2="${x(last)}" y1="${y(v)}" y2="${y(v)}" stroke="#dce2ea" stroke-dasharray="3 4"/><text x="${width-1}" y="${y(v)}" dominant-baseline="middle" text-anchor="end" fill="#617083" font-size="11">${v.toFixed(2)}</text>`).join('');
    const line = prices.map((price,i) => `${i ? 'L' : 'M'}${x(i).toFixed(2)},${y(price).toFixed(2)}`).join(' ');
    svg.querySelector('.price-line').setAttribute('d', line);
    svg.querySelector('.price-shade').setAttribute('d', `${line} L${x(last)},${height} L${left},${height} Z`);
    guide.setAttribute('y1', top);
    guide.setAttribute('y2', bottom);
    chart.querySelector('.chart-dates').style.paddingRight = rightGutter+'px';
    showDay(index);
  }
  function selectAt(event) {
    const chartX = event.clientX - svg.getBoundingClientRect().left;
    showDay(Math.round(last * (chartX-left) / plotWidth));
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
  layout();
  resizeObserver = new ResizeObserver(layout);
  resizeObserver.observe(svg);
}
