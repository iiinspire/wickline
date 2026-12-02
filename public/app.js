const byId = (id) => document.getElementById(id);
const set = (id, value) => { byId(id).textContent = value; };
const press = (id, state) => byId(id).setAttribute('aria-pressed', String(state));
const asNum = (value) => {
  if (value == null || value === '' || typeof value === 'object') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
};
const timestamp = (value) => {
  let num = asNum(value);
  if (num == null && typeof value === 'string') num = Date.parse(value) / 1000;
  return Number.isFinite(num) ? (num > 100000000000 ? num / 1000 : num) : null;
};
const number = (value, digits = 2) => asNum(value) == null ? '—' : Number(value).toLocaleString('en-US', {maximumFractionDigits: digits});
const price = (value) => number(value, 6);
const pct = (value) => asNum(value) == null ? '—' : (value > 0 ? '+' : '') + number(value, 2) + '%';
const date = (value, compact = false) => {
  const t = timestamp(value);
  if (t == null) return '—';
  const iso = new Date(t * 1000).toISOString();
  return compact ? iso.slice(5, 10) + ' ' + iso.slice(11, 16) : iso.slice(0, 16).replace('T', ' ');
};
const plain = (label) => typeof label === 'string' ? label.replace(/[_-]+/g, ' ') : '';
const title = (label) => {
  const word = plain(label).toLowerCase();
  return word.charAt(0).toUpperCase() + word.slice(1);
};
const tradeSide = (trade) => plain(trade.side).toLowerCase();
const isBuy = (trade) => ['buy','entry','enter','long'].includes(tradeSide(trade));
const state = {desk: null, candles: [], averages: [], strengths: [], trades: [], curve: [], view: 'market', ledger: 'proof', cursor: 0, window: 48, timer: null, pending: false};

function indicators(candles) {
  const averages = [], strengths = [];
  let sum = 0, gain = 0, loss = 0;
  candles.forEach((bar, i) => {
    sum += bar[4];
    if (i >= 200) sum -= candles[i - 200][4];
    averages.push(i < 199 ? null : sum / 200);
    if (i > 0) {
      const change = bar[4] - candles[i - 1][4];
      const up = Math.max(0, change), down = Math.max(0, -change);
      if (i <= 2) { gain += up / 2; loss += down / 2; }
      else { gain = (gain + up) / 2; loss = (loss + down) / 2; }
    }
    strengths.push(i < 2 ? null : loss === 0 ? (gain === 0 ? 50 : 100) : 100 - 100 / (1 + gain / loss));
  });
  return {averages, strengths};
}

function normalize(desk) {
  const oldTime = state.candles[state.cursor]?.[0];
  state.desk = desk;
  state.candles = (desk.candles || []).map(row => Array.isArray(row) && [timestamp(row[0]), ...row.slice(1, 6).map(asNum)])
    .filter(row => row && row.length >= 5 && row.slice(0, 5).every(n => n != null))
    .sort((a,b) => a[0] - b[0]);
  Object.assign(state, indicators(state.candles));
  state.trades = (desk.replay?.trades || []).map(t => ({...t, time: timestamp(t.time)}))
    .filter(t => t.time != null).sort((a,b) => a.time - b.time);
  const points = desk.replay?.equityCurve || [];
  state.curve = points.map((point, i) => {
    if (Array.isArray(point)) return {time: timestamp(point[0]), equity: asNum(point[1])};
    if (point && typeof point === 'object') return {...point, time: timestamp(point.time), equity: asNum(point.equity)};
    if (points.length === state.candles.length) return {time: state.candles[i][0], equity: asNum(point)};
    return null;
  }).filter(p => p && p.time != null && p.equity != null).sort((a,b) => a.time - b.time);
  const oldIndex = state.candles.findIndex(c => c[0] >= oldTime);
  if (oldTime != null && oldIndex !== -1) state.cursor = oldIndex;
  else {
    const firstTrade = state.candles.findIndex(c => c[0] >= state.trades[0]?.time);
    state.cursor = Math.min(Math.max(0,state.candles.length - 1), Math.max(Math.min(199,state.candles.length - 1), firstTrade > 0 ? firstTrade - 3 : 0));
  }
}

function endIndex() { return state.view === 'replay' ? state.cursor : state.candles.length - 1; }
function visibleTrades() {
  const until = state.candles[endIndex()]?.[0];
  return state.trades.filter(t => t.time <= until);
}
function stop() {
  if (state.timer != null) clearInterval(state.timer);
  state.timer = null;
  set('play', 'Play');
}
function switchView(view) {
  stop();
  state.view = view;
  state.ledger = view === 'replay' ? 'paper' : 'proof';
  render();
}
function advance(index) {
  state.cursor = Math.max(0, Math.min(index, state.candles.length - 1));
  if (state.cursor >= state.candles.length - 1) stop();
  render();
}
function nextTradeIndex() {
  const next = state.trades.find(t => t.time > state.candles[state.cursor]?.[0]);
  return next ? state.candles.findIndex(c => c[0] >= next.time) : -1;
}
function line(node, cls, value) {
  const el = document.createElement('span');
  el.className = cls; el.textContent = value; node.append(el);
  return el;
}
function note(parent, value, cls = 'empty') {
  const el = document.createElement('p'); el.className = cls; el.textContent = value; parent.append(el);
}

function drawChart() {
  const canvas = byId('chart'), ctx = canvas.getContext('2d');
  const {width: w, height: h} = canvas.getBoundingClientRect();
  if (!ctx || !w || !h) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
  ctx.setTransform(dpr,0,0,dpr,0,0);
  const end = endIndex(), start = Math.max(0,end - state.window + 1);
  const bars = state.candles.slice(start,end + 1);
  const empty = byId('chart-empty');
  empty.hidden = bars.length > 0;
  if (!bars.length) return;
  const left = 1, right = w - (w < 420 ? 49 : 61), top = 12, bottom = h - 43;
  const step = (right - left) / bars.length, x = i => left + step * (i + 0.5);
  const avgs = state.averages.slice(start,end + 1);
  const samples = [...bars.flatMap(b => [b[2],b[3]]), ...avgs.filter(v => v != null)];
  let low = Math.min(...samples), high = Math.max(...samples);
  const spread = Math.max(high-low, Math.abs(high) * 0.0005, 0.00000001);
  high += spread * 0.07; low -= spread * 0.07;
  const y = val => top + (high-val)/(high-low) * (bottom-top);
  ctx.font = '10px ui-monospace, monospace';
  ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.lineWidth = 1;
  for (let i = 0; i < 4; i++) {
    const val = high - (high-low) * i / 3, at = y(val);
    ctx.strokeStyle = '#35483e'; ctx.setLineDash([2,4]); ctx.beginPath();
    ctx.moveTo(left,at); ctx.lineTo(right,at); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = '#a7bdab'; ctx.fillText(price(val), right + 5, at);
  }
  const peak = Math.max(0.0000001,...bars.map(b => b[5] || 0));
  const bw = Math.max(1,Math.min(10,step * 0.68));
  bars.forEach((b,i) => {
    const rise = b[4] >= b[1], color = rise ? '#9bddab' : '#e8aa94', at = x(i);
    ctx.strokeStyle = color; ctx.beginPath(); ctx.moveTo(at,y(b[2])); ctx.lineTo(at,y(b[3])); ctx.stroke();
    ctx.fillStyle = color; ctx.fillRect(at - bw/2,Math.min(y(b[1]),y(b[4])),bw,Math.max(1.3,Math.abs(y(b[1])-y(b[4]))));
    const vol = (b[5] || 0) / peak * 20;
    ctx.fillStyle = rise ? '#426c50' : '#785d50'; ctx.fillRect(at-bw/2,h - 18 - vol,bw,vol);
  });
  ctx.strokeStyle = '#ead078'; ctx.lineWidth = 1.5; ctx.beginPath();
  let drew = false;
  avgs.forEach((val,i) => { if (val == null) return; if (drew) ctx.lineTo(x(i),y(val)); else ctx.moveTo(x(i),y(val)); drew = true; });
  ctx.stroke();
  if (state.view === 'replay') {
    visibleTrades().filter(t => t.time >= bars[0][0]).forEach(t => {
      const i = bars.findIndex(b => b[0] >= t.time);
      if (i < 0) return;
      const buy = isBuy(t), px = x(i), py = buy ? y(bars[i][3]) + 2 : y(bars[i][2]) - 2, size = buy ? 5 : -5;
      ctx.fillStyle = buy ? '#d0f173' : '#f7ba92'; ctx.beginPath();
      ctx.moveTo(px,py); ctx.lineTo(px-3.5,py+size); ctx.lineTo(px+3.5,py+size); ctx.closePath(); ctx.fill();
    });
  }
  ctx.fillStyle = '#a7bdab'; ctx.textBaseline = 'bottom';
  const ticks = w < 440 ? 3 : 5;
  for (let i=0; i<ticks; i++) {
    const b = Math.round((bars.length - 1) * i / (ticks - 1));
    const iso = date(bars[b][0],true);
    ctx.textAlign = i === 0 ? 'left' : i === ticks-1 ? 'right' : 'center';
    ctx.fillText(state.window >= 288 ? iso.slice(0,5) + ' ' + iso.slice(6,8) + 'h' : iso.slice(-5),x(b),h-1);
  }
  canvas.setAttribute('aria-label','HSK 15-minute candles from ' + date(bars[0][0]) + ' to ' + date(bars.at(-1)[0]) + ' UTC. Latest close ' + price(bars.at(-1)[4]) + ' USDT.');
}

function replaySignal(i) {
  const bar = state.candles[i], rsi = state.strengths[i], sma = state.averages[i];
  if (!bar || sma == null || rsi == null) return {signal:'Warming up',reason:'The strategy needs 200 closed candles before it can open a position.'};
  if (bar[5] <= 0) return {signal:'Hold',reason:'No reported trading volume on this closed candle.'};
  const lastFill = visibleTrades().at(-1);
  if (lastFill && isBuy(lastFill)) {
    if (bar[4] <= Number(lastFill.price) * 0.97) return {signal:'Sell',reason:'The close reached the 3% stop below the paper entry.'};
    if (rsi > 70) return {signal:'Sell',reason:'RSI (2) closed above 70 while a paper position was open.'};
    return {signal:'Hold',reason:'The paper position is open. Neither the RSI exit nor the closing-price stop has triggered.'};
  }
  if (bar[4] <= sma) return {signal:'Hold',reason:'The close is below the 200-bar average. The trend filter blocks entry.'};
  if (rsi < 5) return {signal:'Buy',reason:'RSI (2) closed below 5 while the price was above the 200-bar average.'};
  return {signal:'Hold',reason:'The closing price passes the trend filter. RSI (2) has not fallen below 5.'};
}

function renderMarket() {
  const live = state.desk.live || {}, paper = state.view === 'replay';
  press('market-mode', !paper); press('replay-mode', paper);
  byId('replay-controls').hidden = !paper;
  const i = endIndex(), bar = state.candles[i], first = state.candles[Math.max(0,i - state.window + 1)];
  const latest = bar?.[4] ?? (!paper ? live.price : null);
  set('last-price', price(latest));
  const delta = first && first[1] > 0 && latest != null ? (latest / first[1] - 1) * 100 : null;
  set('price-change', delta == null ? '' : pct(delta) + ' in view');
  byId('price-change').className = delta < 0 ? 'move down' : 'move up';
  const asOf = live.asOf ?? bar?.[0];
  const sourceLabel = typeof live.source === 'string' && !live.source.includes('://') ? live.source : 'Gate spot market';
  set('market-source', sourceLabel);
  set('chart-time', paper ? 'Replay candle · ' + date(bar?.[0]) : (live.stale ? 'Delayed market feed · ' : 'Latest closed candle · ') + date(asOf));
  const signal = paper ? replaySignal(i) : live;
  set('decision-title', paper ? 'Replay signal' : 'Strategy signal');
  set('signal', plain(signal.signal) ? title(signal.signal) : 'Unavailable');
  set('signal-reason', signal.reason || 'No signal reason returned by the market feed.');
  set('rsi', number(paper ? state.strengths[i] : live.rsi,2));
  set('sma', price(paper ? state.averages[i] : live.sma));
  const range = byId('replay-range');
  range.max = String(Math.max(0, state.candles.length-1)); range.value = String(state.cursor);
  range.disabled = !state.candles.length;
  set('replay-cursor', date(state.candles[state.cursor]?.[0],true) + ' UTC');
  byId('next-candle').disabled = !bar || state.cursor >= state.candles.length - 1;
  byId('next-trade').disabled = nextTradeIndex() < 0;
  byId('play').disabled = state.candles.length < 2;
  if (!bar) set('chart-empty','No closed candles available.');
  drawChart();
}

function readableAmount(raw, fallbackUnit) {
  if (typeof raw === 'string' && asNum(raw) == null) return raw || '—';
  if (raw && typeof raw === 'object') {
    const value = raw.formatted ?? raw.display ?? raw.amount ?? raw.quantity;
    return value == null ? '—' : readableAmount(value, raw.symbol || raw.unit || fallbackUnit);
  }
  return asNum(raw) == null ? '—' : number(raw,6) + (fallbackUnit ? ' ' + fallbackUnit : '');
}

function execution() {
  const bot = state.desk.bot || {};
  const analog=state.desk.analogs;
  byId('historical-context').hidden=state.view==='replay';
  set('analog-result',analog ? analog.up+' of '+analog.k+' similar historical windows closed higher one hour later. Median move '+pct(analog.medianPct)+'. Matches use RSI, distance to SMA and recent return. Orders follow the pullback rules.' : 'Too few completed historical windows for a comparison.');
  set('runner-status', title(bot.status) || (bot.running ? 'Running' : 'Idle'));
  set('execution-reason', bot.reason || plain(bot.lastAction) || 'Waiting for an executor update.');
  set('position',readableAmount(bot.position,bot.positionSymbol || ''));
  set('spent',readableAmount(bot.spent,bot.spendSymbol || ''));
  set('testnet-realized',readableAmount(bot.realized,bot.spendSymbol || ''));
}

function performance() {
  const replay = state.desk.replay || {}, cap = asNum(replay.startingCash);
  const paper = state.view === 'replay', final = !paper || state.cursor === state.candles.length - 1;
  let equity, ret, hold, drawdown, closed;
  if (final) {
    ({equity,returnPct:ret,holdPct:hold,maxDrawdownPct:drawdown,closedTrades:closed} = replay);
  } else {
    const bar = state.candles[state.cursor], until = bar?.[0];
    const points = state.curve.filter(p => p.time <= until);
    equity = points.at(-1)?.equity ?? cap;
    ret = cap > 0 && equity != null ? (equity / cap - 1) * 100 : null;
    let peak = cap, worst = 0;
    points.forEach(({equity: e}) => { peak = Math.max(peak ?? e,e); if (peak > 0) worst = Math.max(worst,(peak - e)/peak*100); });
    drawdown = points.length || cap != null ? worst : null;
    const benchmarkTime = state.curve[0]?.time;
    const benchmark = asNum(replay.holdStartPrice) ?? state.candles.find(c => c[0] === benchmarkTime)?.[4];
    hold = benchmark > 0 && until >= benchmarkTime ? (bar[4] / benchmark - 1) * 100 : null;
    closed = visibleTrades().filter(t => !isBuy(t)).length;
  }
  set('equity',asNum(equity) == null ? '—' : number(equity) + ' USDT');
  set('pnl',asNum(equity) == null || cap == null ? '—' : (equity > cap ? '+' : '') + number(equity - cap) + ' USDT');
  set('return',pct(ret)); set('hold-return',pct(hold));
  set('drawdown',asNum(drawdown) == null ? '—' : number(Math.abs(drawdown)) + '%');
  set('closed-trades',number(closed,0));
  const lastTrade = (paper ? visibleTrades() : state.trades).at(-1);
  const inventory = final && asNum(replay.openPosition) != null ? asNum(replay.openPosition) : lastTrade && isBuy(lastTrade) ? asNum(lastTrade.amount) : 0;
  const close = state.candles[endIndex()]?.[4];
  set('paper-position',readableAmount(inventory,'HSK'));
  set('paper-cash',asNum(equity) != null && inventory != null && close != null ? readableAmount(Number(equity) - inventory * close,'USDT') : '—');
  set('performance-caption',(paper ? 'Through ' + date(state.candles[state.cursor]?.[0]) + ' UTC' : 'Full historical sample') + (cap == null ? '' : ' · Starting cash ' + number(cap) + ' USDT') + ' · Next-bar opening fills' + (replay.costPerSideBps != null ? ' · ' + number(replay.costPerSideBps) + ' bps cost per side' : ''));
}

function ledger() {
  const list = byId('ledger-list'), paper = state.ledger === 'paper';
  list.replaceChildren();
  press('proof-tab', !paper); press('paper-tab', paper);
  const proof = state.desk.proof || {};
  if (!paper) {
    set('ledger-caption','On-chain receipts · HashKey Chain testnet');
    const seen = new Set(), receipts = (proof.receipts || []).filter(r => {
      if (!/^0x[a-fA-F0-9]{64}$/.test(r.hash) || seen.has(r.hash)) return false;
      seen.add(r.hash); return true;
    });
    if (!receipts.length) note(list,'No confirmed testnet receipts are available yet.');
    for (const receipt of receipts) {
      const row = document.createElement('div'); row.className = 'entry';
      line(row,'label',receipt.label || 'Testnet transaction');
      const details = [];
      if (receipt.signalTime != null) details.push('Historical signal ' + date(receipt.signalTime) + ' UTC');
      if (receipt.executedAt != null) details.push('Mined ' + date(receipt.executedAt) + ' UTC');
      if (receipt.amountIn && receipt.amountOut) details.push(number(receipt.amountIn,8)+(receipt.side==='BUY'?' tUSDT → ':' WHSK → ')+number(receipt.amountOut,8)+(receipt.side==='BUY'?' WHSK':' tUSDT'));
      if (receipt.block != null) details.push('Block ' + number(receipt.block,0));
      line(row,'meta',details.join(' · ') || 'Confirmed testnet transaction');
      const link = document.createElement('a'); link.className='right'; link.target='_blank'; link.rel='noopener noreferrer';
      link.href='https://testnet-explorer.hskchain.net/tx/' + receipt.hash; link.textContent = receipt.hash.slice(0,8) + '…' + receipt.hash.slice(-5) + ' ↗';
      link.setAttribute('aria-label','Open ' + (receipt.label || 'transaction') + ' on the testnet explorer'); row.append(link); list.append(row);
    }
    if (proof.summary) note(list,proof.summary,'footnote');
    return;
  }
  set('ledger-caption',state.view === 'replay' ? 'Simulated fills through the selected candle.' : 'Simulated fills from the full historical sample.');
  const trades = (state.view === 'replay' ? visibleTrades() : state.trades).slice().reverse();
  if (!trades.length) note(list,'No simulated fills in this period.');
  for (const t of trades.slice(0,12)) {
    const row = document.createElement('div'); row.className='entry';
    line(row,'label',title(t.side) + ' HSK');
    const pieces = [date(t.time) + ' UTC'];
    if (asNum(t.price) != null) pieces.push(price(t.price) + ' USDT/HSK');
    if (asNum(t.amount) != null) pieces.push(number(t.amount,4) + ' HSK');
    line(row,'meta',pieces.join(' · ')); line(row,'right',t.reason || 'Paper fill'); list.append(row);
  }
  if (trades.length > 12) note(list,'Showing the latest 12 of ' + trades.length + ' fills.','footnote');
}
function render() {
  if (!state.desk) return;
  renderMarket(); execution(); performance(); ledger();
}
async function refresh() {
  if (state.pending) return;
  state.pending = true;
  const refreshButton = byId('refresh'), status = byId('fetch-status');
  refreshButton.disabled = true;
  try {
    const response = await fetch('/api/desk', {cache:'no-store'});
    if (!response.ok) throw new Error('Desk response ' + response.status);
    const desk = await response.json();
    normalize(desk); render();
    status.hidden = !desk.live?.stale;
    if (!status.hidden) status.textContent = 'The market feed is delayed. The last available closed candles are shown.';
  } catch {
    status.hidden = false;
    status.textContent = state.desk ? 'Refresh failed. Showing the last desk snapshot.' : 'Desk data could not load. Use Refresh data to try again.';
    if (!state.desk) {
      set('chart-empty','Market data unavailable.'); set('signal','Unavailable'); set('signal-reason','No market snapshot loaded.');
      set('execution-reason','No executor snapshot loaded.'); set('runner-status','Unknown'); set('ledger-list','No records loaded.');
    }
  } finally { state.pending = false; refreshButton.disabled = false; }
}
byId('refresh').addEventListener('click',refresh);
byId('market-mode').addEventListener('click',() => switchView('market'));
byId('replay-mode').addEventListener('click',() => switchView('replay'));
byId('open-replay').addEventListener('click',() => { switchView('replay'); byId('replay-mode').focus(); byId('desk').scrollIntoView(); });
byId('proof-tab').addEventListener('click',() => { state.ledger='proof'; if (state.desk) ledger(); });
byId('paper-tab').addEventListener('click',() => { state.ledger='paper'; if (state.desk) ledger(); });
byId('replay-range').addEventListener('input',event => { stop(); advance(Number(event.target.value)); });
byId('next-candle').addEventListener('click',() => { stop(); advance(state.cursor + 1); });
byId('next-trade').addEventListener('click',() => { const next=nextTradeIndex(); stop(); if(next>=0) advance(next); });
byId('play').addEventListener('click',() => {
  if (state.timer != null) { stop(); return; }
  if (state.cursor >= state.candles.length-1) advance(0);
  set('play','Pause'); state.timer=setInterval(() => advance(state.cursor+1),400);
});
for (const button of document.querySelectorAll('[data-bars]')) button.addEventListener('click',() => {
  state.window=Number(button.dataset.bars);
  for (const el of document.querySelectorAll('[data-bars]')) el.setAttribute('aria-pressed',String(el===button));
  if (state.desk) renderMarket();
});
new ResizeObserver(drawChart).observe(byId('chart').parentElement);
document.addEventListener('visibilitychange',() => { if (document.hidden) stop(); });
setInterval(() => { if (!document.hidden && state.view === 'market') refresh(); },60000);
refresh();
