(() => {
  const dashboard = document.querySelector('#dashboard');
  const nav = document.querySelector('#platform-nav');
  const dialog = document.querySelector('#record-detail');
  const connection = document.querySelector('#dashboard-connection');
  const dateOptions = {month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'};
  let dateTime = new Intl.DateTimeFormat('zh-CN', {...dateOptions, timeZone: 'Asia/Shanghai'});
  let data;
  let request;
  let displayedStore;
  let detailError;
  let needsRender = false;

  const statuses = {
    success: '同步成功', partial: '部分成功', failed: '同步失败', pending: '待采集', running: '采集中',
    complete: '完整', empty: '已确认空表', blocked: '受限', unverified: '待核实',
  };
  const fieldLabels = {
    label: '指标', value: '数值', unit: '单位', productId: '商品 ID', productName: '商品名称',
    title: '名称', name: '名称', sku: 'SKU', skc: 'SKC', spu: 'SPU', currency: '币种',
    amount: '金额', count: '数量', price: '价格', status: '状态', period: '统计期', date: '日期',
    capturedAt: '采集时间', observedAt: '采集时间', orderId: '订单号',
  };
  const integer = new Intl.NumberFormat('zh-CN');
  const currency = new Intl.NumberFormat('zh-CN', {style: 'currency', currency: 'CNY'});
  const time = value => value && Number.isFinite(Date.parse(value)) ? dateTime.format(new Date(value)) : '—';
  const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[char]));
  const link = params => {
    const query = new URLSearchParams(Object.entries(params).filter(([, value]) => value));
    return query.size ? '#' + escape(query.toString()) : '#overview';
  };

  // 金额和报价使用定点数，只在展示人民币时舍入到分。
  const scale = 1_000_000_000n;
  function decimal(value) {
    const match = /^(-?)(\d+)(?:\.(\d{1,9}))?$/.exec(String(value));
    if (!match) return null;
    const units = BigInt(match[2]) * scale + BigInt((match[3] || '').padEnd(9, '0'));
    return match[1] ? -units : units;
  }

  function cny(value) {
    const divisor = scale * scale / 100n;
    const absolute = value < 0 ? -value : value;
    return Number((absolute + divisor / 2n) / divisor) / 100 * (value < 0 ? -1 : 1);
  }

  function formatConversion(conversion) {
    const value = decimal(conversion?.cny);
    return value === null ? '—' : currency.format(cny(value * scale));
  }

  function sales(stores) {
    let amount = 0n;
    let covered = 0;
    const missing = new Set();
    for (const store of stores) {
      const original = decimal(store.metrics?.sales);
      if (original === null) continue;
      const rate = decimal(data.quotes[store.currency]?.rate);
      if (rate === null) {
        missing.add(store.currency || '币种待核对');
        continue;
      }
      covered++;
      amount += original * rate;
    }
    return {amount: cny(amount), covered, missing: [...missing]};
  }

  const status = value => `<span class="badge status status-${escape(value)}">${escape(statuses[value] || '待核实')}</span>`;
  const navLink = (href, label, active) =>
    `<a class="nav-link${active ? ' active' : ''}" href="${href}" ${active ? 'aria-current="page"' : ''}>${escape(label)}</a>`;
  const storeLink = store => link({platform: store.platform, store: store.id});
  const storeMeta = store => [store.mode, store.site, store.currency].filter(Boolean).join(' · ');
  const orderCount = stores => {
    const known = stores.map(store => store.metrics?.orders).filter(value => value != null && /^\d+$/.test(String(value)));
    return {value: known.length ? integer.format(known.reduce((total, value) => total + Number(value), 0)) : '—', count: known.length};
  };
  const coverageText = (total, count) => {
    const covered = total.covered ? `已折算 ${total.covered}/${count} 家店` : '统一销售额尚未接入';
    return total.missing.length ? `${total.covered ? covered + ' · ' : ''}报价待补 · ${total.missing.join('、')}` : covered;
  };

  function heading(platform, store) {
    const title = store?.name || platform?.name || '全店经营总览';
    const relevantStores = data.stores.filter(item => !platform || item.platform === platform.id);
    const newest = relevantStores.map(item => item.sync.lastSuccessAt).filter(Boolean).sort().at(-1);
    return `<nav class="breadcrumb" aria-label="当前位置"><a href="#overview">全店总览</a>
      ${platform ? `<span>›</span><a href="${link({platform: platform.id})}">${escape(platform.name)}</a>` : ''}
      ${store ? `<span>›</span><span aria-current="page">${escape(store.name)}</span>` : ''}</nav>
      <header class="page-heading"><div><h1>${escape(title)}</h1><p class="meta">${store ?
        escape([storeMeta(store) || platform.name, store.externalId && `店铺编号 ${store.externalId}`].filter(Boolean).join(' · ')) :
        newest ? `最近取得数据 ${time(newest)} · 北京时间` : '等待首轮采集'}</p></div>
        ${store ? status(store.sync.status) : ''}</header>`;
  }

  function metrics(stores, planned) {
    const total = sales(stores);
    const orders = orderCount(stores);
    const withData = stores.filter(store => store.sync.lastSuccessAt).length;
    const attention = stores.filter(store => ['partial', 'failed', 'blocked'].includes(store.sync.status)).length;
    return `<section class="metrics" aria-label="关键指标">
      <article class="metric card"><div class="card-body"><span>折算销售额</span><strong>${total.covered ? currency.format(total.amount) : '—'}</strong><small>${escape(coverageText(total, stores.length))}</small></div></article>
      <article class="metric card"><div class="card-body"><span>销售订单</span><strong>${orders.value}</strong><small>${orders.count ? '覆盖 ' + orders.count + ' 家店' : '尚未取得店铺级订单笔数'}</small></div></article>
      <article class="metric card"><div class="card-body"><span>需关注同步</span><strong>${integer.format(attention)}</strong><small>部分成功、失败或受限的店铺</small></div></article>
      <article class="metric card"><div class="card-body"><span>已接入店铺</span><strong>${stores.length} / ${planned}</strong><small>${withData} 家已取得数据</small></div></article>
    </section>`;
  }

  const missingSales = {
    shein: '首页成交金额暂缺',
    shopee: '现有销量件数与结算摘要，缺成交金额',
    temu: '现有销量件数与商品流量，缺店铺成交金额',
    tiktok: '销售表现页暂未取得实际金额',
  };
  const missingOrders = {
    shein: '已采销量件数与支付人数，缺订单笔数',
    shopee: '已采销量件数，缺订单笔数',
    temu: '已采商品维度订单，缺店铺总笔数',
    tiktok: '销售表现页暂未取得订单笔数',
  };

  function storeSales(store) {
    const normalized = store.metrics?.sales;
    if (normalized != null) {
      return {title:'原币销售额', value:[normalized, store.currency].filter(Boolean).join(' ')};
    }
    const native = store.highlights?.find(item => item.groupId === 'SH01' && item.label === '成交金额');
    if (native) {
      const date = native.sourceTime ? '平台更新 ' + native.sourceTime : '采集于 ' + time(native.observedAt);
      return {title:'平台成交金额', value:native.value, note:`SHEIN 首页 · ${date} · 统计周期待核对`};
    }
    return {title:'销售额', value:'—', note:missingSales[store.platform]};
  }

  function storeOrders(store) {
    const orders = orderCount([store]);
    return {title:'销售订单', value:orders.value, note:orders.count ? null : missingOrders[store.platform]};
  }

  function storeTable(stores) {
    if (!stores.length) return '<p class="card-body empty">暂无已接入店铺。</p>';
    const cell = metric => `<td>${escape(metric.value)}${metric.note ? `<small>${escape(metric.title === '平台成交金额' ? metric.title + ' · ' + metric.note : metric.note)}</small>` : ''}</td>`;
    return `<div class="table-scroll table-responsive" tabindex="0" aria-label="店铺列表"><table class="table table-vcenter card-table">
      <thead><tr><th scope="col">店铺</th><th scope="col">同步状态</th><th scope="col">销售额</th><th scope="col">销售订单</th><th scope="col">最近取得数据</th></tr></thead>
      <tbody>${stores.map(store => `<tr>
        <td><a class="store-link" href="${storeLink(store)}">${escape(store.name)}</a><small>${escape(storeMeta(store))}</small></td>
        <td>${status(store.sync.status)}</td>${cell(storeSales(store))}${cell(storeOrders(store))}
        <td>${time(store.sync.lastSuccessAt)}</td></tr>`).join('')}</tbody></table></div>`;
  }

  function highlightPanel(stores, showStore, limit = Infinity) {
    const items = stores.flatMap(store => (store.highlights || []).slice(0, limit).map(item => ({store, item})));
    if (!items.length) return '';
    return `<section class="panel card"><header class="panel-heading card-header"><h2 class="card-title">最近采集指标</h2></header>
      <ul class="branch-list highlight-list list-group list-group-flush">${items.map(({store, item}) => `
        <li class="list-group-item"><small>${escape(item.label)}</small>
        <strong class="highlight-value">${escape(item.value ?? '—')} ${escape(item.unit)}</strong>
        <small>${showStore ? `<a href="${storeLink(store)}">${escape(store.name)}</a> · ` : ''}${sourceLink(item.item, item.sourceUrl)} · ${time(item.observedAt)}</small></li>`).join('')}</ul>
      </section>`;
  }

  function overview() {
    const comparison = data.platforms.map(platform => {
      const stores = data.stores.filter(store => store.platform === platform.id);
      return {platform, total: sales(stores), count: stores.length, observed: stores.filter(store => store.sync.lastSuccessAt).length};
    });
    const showSales = comparison.some(row => row.total.covered);
    const largest = Math.max(1, ...comparison.map(row => row.total.amount));
    const planned = data.platforms.reduce((sum, platform) => sum + platform.storeCount, 0);
    const attention = [...data.stores].sort((a, b) => Number(a.sync.status === 'success') - Number(b.sync.status === 'success'));
    return `${heading()}${metrics(data.stores, planned)}
      <div class="dashboard-grid">
        <section class="panel card"><header class="panel-heading card-header"><h2 class="card-title">${showSales ? '平台销售概况 · 人民币' : '平台采集覆盖'}</h2></header>
          <div class="card-body platform-compare">${comparison.map(({platform, total, count, observed}) => {
            const ratio = showSales ? Math.max(0, total.amount) / largest : observed / Math.max(1, platform.storeCount);
            return `<a class="platform-row" href="${link({platform: platform.id})}">
              <span class="platform-name"><strong>${escape(platform.name)}</strong><small>${count} / ${platform.storeCount} 家店铺</small></span>
              <span class="chart-track progress" aria-hidden="true"><span class="progress-bar" style="width:${Math.min(100, ratio * 100)}%"></span></span>
              ${showSales ? `<span><strong>${total.covered ? currency.format(total.amount) : '—'}</strong><small>${escape(coverageText(total, count))}</small></span>` :
                `<span><strong>${observed} 家</strong><small>已取得数据</small></span>`}
            </a>`;
          }).join('')}</div>
        </section>
        <section class="panel card"><header class="panel-heading card-header"><h2 class="card-title">同步状态</h2></header>
          ${attention.length ? `<ul class="branch-list list-group list-group-flush">${attention.map(store => `
            <li class="list-group-item"><a href="${storeLink(store)}"><strong>${escape(store.name)}</strong>${status(store.sync.status)}
              <small>${escape(store.sync.message)}</small></a></li>`).join('')}</ul>` :
            '<p class="card-body empty">完成店铺绑定后显示采集状态。</p>'}</section>
      </div>
      <section class="panel card"><header class="panel-heading card-header"><h2 class="card-title">店铺快照</h2></header>${storeTable(data.stores)}</section>
      ${highlightPanel(data.stores, true, 3)}`;
  }


  const formatCount = (value, unit = '') => Number.isSafeInteger(value) ? integer.format(value) + (unit ? ' ' + unit : '') : '—';
  const periodLabel = period => period ? time(period.startAt) + ' 至 ' + time(period.endAt) : '统计期未核实';
  const windowLabel = window => window ? window.start + ' 起 ' + window.days + ' 天' : '';
  const metricSourceLabels = { complete: '已对账', partial: '部分覆盖', historical: '历史快照', unavailable: '待核实' };
  const trendSourceLabels = { fresh: '时效内', retained: '保留上次结果', stale: '历史数据', missing: '暂无可对账数据' };

  function sheinMetricPanel(metrics) {
    if (!metrics) return '';
    const { shipping, returns, returnRequests, clearance, upcomingClearance, expiringViolations, products, salesTrend, money } = metrics;
    const shipScopes = (shipping?.scopes || []).filter(scope => scope.orders != null)
      .map(scope => scope.name + ' ' + formatCount(scope.orders, '单')).join(' · ');
    const shipStates = (shipping?.statuses || []).map(state => state.status + ' ' + formatCount(state.orders, '单'));
    if (shipping?.unknownStatusOrders) shipStates.push('状态待核实 ' + formatCount(shipping.unknownStatusOrders, '单'));
    const requestText = returnRequests?.requests == null ? '' :
      (returnRequests.live ? '退货申请 ' : '申请归档 ') + time(returnRequests.observedAt) + ' · ' + formatCount(returnRequests.requests, '单') +
      ' · 发起量 ' + formatCount(returnRequests.requestedUnits, '件');
    const returnText = returns?.returnOrders == null ? '' :
      formatCount(returns.returnOrders, '单') + ' · 预计 ' + formatCount(returns.expectedUnits, '件') +
      ' · 平台执行字段 ' + formatCount(returns.platformExecutedUnits, '件');
    const layers = products?.layers;
    const productText = layers ? 'SPU ' + formatCount(layers.spu) + ' · SKC ' + formatCount(layers.skc) + ' · SKU ' + formatCount(layers.sku) : '';
    const fullCatalog = products?.historicalCoverage;
    const fullCatalogText = fullCatalog ? '最近完整目录 · ' + time(fullCatalog.observedAt) +
      ' · SPU ' + formatCount(fullCatalog.spu) + ' · SKC ' + formatCount(fullCatalog.skc) : '';
    const nearest = upcomingClearance?.nearest;
    const nearestText = nearest ? '最近预计退供日 ' + nearest.date + ' · ' + formatCount(nearest.skcs, '个 SKC') : '';
    const trendText = salesTrend?.units == null ? '' : formatCount(salesTrend.units, '件') + ' · ' + periodLabel(salesTrend.period);
    const formatMetric = metric => formatCount(metric?.value, metric?.unit);
    const evidenceText = metric => metric?.sourceObservedAt ? metricSourceLabels[metric.status] : '';
    const clearanceCoverage = clearance?.counts ?
      formatCount(clearance.counts.skcs, '个 SKC') + ' · ' + formatCount(clearance.counts.skus, '个 SKU') : '';
    const overdue = expiringViolations?.platformDueSoon;
    const dueSoon = overdue?.value != null ?
      '平台「可申诉即将超时」' + formatCount(overdue.value, '条') + ' · ' + time(overdue.sourceObservedAt) : '';
    const conversion = money?.homeAmount;
    const coverage = money?.coverage?.filter(item => item.cnyRows || item.missingQuoteRows).map(item =>
      item.label + ' · ' + formatCount(item.cnyRows, '条可折算') + ' · ' + formatCount(item.missingQuoteRows, '条缺报价'));
    const rows = [
      ['发货订单数', formatCount(shipping?.totalOrdersInObservedScopes, '单'),
        [shipScopes, '按已核验的发货筛选范围去重。全店消费者订单数缺少完整来源。'], shipping?.observedAt],
      ['发货订单状态', shipStates.join(' · ') || '—',
        ['按同批单据的最新已知状态统计，空状态和冲突状态单列。'], shipping?.observedAt],
      ...(metrics.logistics?.sources || []).map(source=>[source.name,formatCount(source.count,'条'),
        [source.count == null ? '待核对' : '平台默认查询范围',
          source.name==='运单报表' && metrics.logistics.matched!=null &&
          '同批发货单有相同揽收批次的运单 ' + formatCount(metrics.logistics.matched,'条')],source.observedAt]),
      ...(metrics.archivedCounts || []).map(item=>[item.name,formatCount(item.count,'条'),['历史归档'],item.observedAt]),
      ['退货数量', returnText || '—',
        [returns?.sourcePurpose === 'audit' && '历史退货列表', requestText,
          returns?.signedOrders != null && '有签收时间 ' + formatCount(returns.signedOrders, '单') + '，实际签收件数待核实。'], returns?.observedAt],
      ['退供预警数量', formatMetric(clearance), [clearanceCoverage, evidenceText(clearance), clearance?.detail], clearance?.sourceObservedAt],
      ['即将退供商品', formatMetric(upcomingClearance),
        [windowLabel(upcomingClearance?.window), nearestText, evidenceText(upcomingClearance), upcomingClearance?.detail], upcomingClearance?.sourceObservedAt],
      ['即将到期的违规记录', formatMetric(expiringViolations),
        [windowLabel(expiringViolations?.window), dueSoon, evidenceText(expiringViolations), expiringViolations?.detail], expiringViolations?.sourceObservedAt],
      ['商品数量', formatMetric(products), [productText, fullCatalogText, evidenceText(products), products?.detail], products?.sourceObservedAt],
      ...(metrics.dailySales || []).slice().reverse().map(day => [
        '经营日报 ' + day.reportDate, day.state === 'complete' ?
          '支付订单 ' + formatCount(day.paidOrders,'笔') + ' · 销量 ' + formatCount(day.salesUnits,'件') :
          day.state === 'pending' ? '待出数' : '待核验',
        ['全部站点 · 自然日', day.percent != null ? '销量日环比 ' + (day.percent > 0 ? '+' : '') + day.percent.toFixed(2) + '%' :
          day.change != null ? '前日销量为零' : '暂无可比数据'], day.observedAt]),
      ...(metrics.dailyStatus && !metrics.dailySales.length ? [['经营日报','读取未通过核验',[],null]] : []),
      ['销量变化趋势', trendText || '—', [trendSourceLabels[salesTrend?.dataState],
        salesTrend?.sourceUpdatedAt && '平台更新 ' + time(salesTrend.sourceUpdatedAt)], salesTrend?.observedAt],
      ['人民币折算', conversion ? formatConversion(conversion) : '—',
        [conversion && '首页成交金额 · ' + conversion.businessDate, ...(coverage || []),
          '金额口径、原币与适用报价齐全时显示折算值。其余记录保留页面原值。'], money?.homeObservedAt],
    ];
    return `<section class="panel card"><header class="panel-heading card-header"><h2 class="card-title">本地计算指标</h2></header>
      <div class="table-scroll table-responsive" tabindex="0" aria-label="本地计算指标"><table class="table table-vcenter card-table">
      <thead><tr><th scope="col">指标</th><th scope="col">结果</th><th scope="col">口径与覆盖</th><th scope="col">采集时间</th></tr></thead>
      <tbody>${rows.map(([name, value, notes, observedAt]) => `<tr><th scope="row">${escape(name)}</th><td>${escape(value)}</td>
        <td>${notes.filter(Boolean).map(note => `<small>${escape(note)}</small>`).join('')}</td><td>${time(observedAt)}</td></tr>`).join('')}</tbody>
      </table></div>${sheinTrendDetails(salesTrend)}</section>`;
  }

  function sheinTrendDetails(trend) {
    if (!trend?.points?.length) return '';
    const rows = trend.points.map(point => `<tr><th scope="row">${time(point.at)}</th><td>${formatCount(point.units, '件')}</td></tr>`).join('');
    const change = trend.dayOverDay;
    const percent = change?.changePercent == null ? '' :
      new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 1 }).format(change.changePercent / 100);
    const daily = change ? '完整自然日销量变化 ' + formatCount(change.changeUnits, '件') + (percent ? ' · ' + percent : ' · 前日销量为零') :
      '累计两天连续且同口径的完整自然日报表后显示日销量变化。';
    return `<details class="card-body"><summary>查看已核对的小时销量</summary><p class="subtle">${escape(daily)}</p>
      <div class="table-scroll table-responsive" tabindex="0" aria-label="经营分析小时销量">
        <table class="table table-vcenter card-table"><thead><tr><th scope="col">小时</th><th scope="col">销量</th></tr></thead><tbody>${rows}</tbody></table>
      </div></details>`;
  }

  function sheinComparisonPanel(comparison, stores) {
    if (!comparison?.coverage) return '';
    const { coverage, period, ranking, aggregate } = comparison;
    const exclusions = { missing: '缺少销量', retained: '上轮保留', stale: '超过时效', scopeUnverified: '比较范围待核实', differentScope: '统计范围不同' };
    const excluded = Object.entries(coverage.exclusions || {}).filter(([, count]) => count > 0)
      .map(([key, count]) => (exclusions[key] || key) + ' ' + formatCount(count, '家')).join(' · ');
    const overview = '计划 ' + formatCount(coverage.expectedStores, '家') + ' · 已接入 ' + formatCount(coverage.registeredStores, '家') +
      ' · 当前可比 ' + formatCount(coverage.comparableStores, '家');
    const names = new Map(stores.map(store => [String(store.id), store]));
    return `<section class="panel card"><header class="panel-heading card-header"><h2 class="card-title">店铺经营排行与汇总</h2></header>
      <div class="card-body"><p class="subtle">${escape(overview)}</p>
      ${excluded ? `<p class="subtle">${escape(excluded)}</p>` : ''}
      <p><strong>多店铺销量汇总</strong> ${formatCount(aggregate?.units, comparison.unit)}${period ? ' · ' + periodLabel(period) : ''}</p>
      ${aggregate?.reason ? `<p class="subtle">${escape(aggregate.reason)}</p>` : ''}</div>
      ${ranking?.rows?.length ? `<div class="table-scroll table-responsive" tabindex="0" aria-label="店铺经营排行"><table class="table table-vcenter card-table">
        <thead><tr><th scope="col">名次</th><th scope="col">店铺</th><th scope="col">销量</th><th scope="col">采集时间</th></tr></thead>
        <tbody>${ranking.rows.map(({ rank, storeId, units, observedAt }) => {
          const store = names.get(String(storeId));
          return `<tr><th scope="row">${formatCount(rank)}</th><td>${store ? `<a href="${storeLink(store)}">${escape(store.name)}</a>` : '—'}</td>
            <td>${formatCount(units, comparison.unit)}</td><td>${time(observedAt)}</td></tr>`;
        }).join('')}</tbody></table></div>` : ''}</section>`;
  }

  function platformView(platform, params) {
    const stores = data.stores.filter(store => store.platform === platform.id);
    const modes = [...new Set(stores.map(store => store.mode).filter(Boolean))];
    const selected = modes.includes(params.get('mode')) ? params.get('mode') : '';
    const visible = selected ? stores.filter(store => store.mode === selected) : stores;
    return `${heading(platform)}${metrics(visible, selected ? visible.length : platform.storeCount)}
      <section class="panel card"><header class="panel-heading card-header"><h2 class="card-title">店铺列表</h2>
        ${modes.length > 1 ? `<form class="filters" id="platform-filter"><label>托管模式
          <select class="form-select" name="mode"><option value="">全部</option>${modes.map(mode =>
            `<option ${selected === mode ? 'selected' : ''}>${escape(mode)}</option>`).join('')}</select></label></form>` : ''}</header>
        ${storeTable(visible)}</section>
      ${platform.id === 'shein' ? sheinComparisonPanel(data.sheinComparison, stores) : ''}
      ${highlightPanel(visible, true)}
      <section class="panel card"><header class="panel-heading card-header"><h2 class="card-title">平台业务范围</h2></header>
        <ul class="branch-list list-group list-group-flush">${platform.groups.map(group => `<li class="list-group-item"><strong>${escape(group.title)}</strong>
          <small>${escape(group.items.join('、'))}</small></li>`).join('')}</ul></section>`;
  }

  function sourceLink(label, url) {
    if (url) {
      try {
        const parsed = new URL(url);
        if (parsed.protocol === 'https:') return `<a href="${escape(parsed.href)}" target="_blank" rel="noopener noreferrer">${escape(label)}</a>`;
      } catch { /* 源地址可能为相对页面路径 */ }
    }
    return escape(label);
  }

  function sourcePanel(snapshots) {
    if (!snapshots.length) return '';
    return `<section class="panel card"><header class="panel-heading card-header"><h2 class="card-title">采集来源与状态</h2></header>
      <div class="table-scroll table-responsive" tabindex="0" aria-label="采集来源与状态"><table class="source-table table table-vcenter card-table">
      <thead><tr><th scope="col">来源</th><th scope="col">最近尝试</th><th scope="col">最近取得数据</th><th scope="col">本次记录</th></tr></thead>
      <tbody>${snapshots.map(snapshot => `<tr><td><strong>${sourceLink(snapshot.item, snapshot.sourceUrl)}</strong>
        ${snapshot.note ? `<small class="source-note">${escape(snapshot.note)}</small>` : ''}
        ${snapshot.scope ? `<small class="source-note">${escape(snapshot.scope)}</small>` : ''}
        ${(snapshot.sources || []).map(sub => `<small class="source-note">${escape(sub.path)} · ${escape(sub.rowsRead ?? '—')}${sub.sourceTotal == null ? '' : ' / ' + escape(sub.sourceTotal)}${sub.pagesRead == null ? '' : ' · 读取 ' + escape(sub.pagesRead) + ' 页'}</small>`).join('')}</td>
        <td>${status(snapshot.status)}<small>${time(snapshot.observedAt)}</small></td>
        <td>${time(snapshot.dataAt)}${snapshot.dataAt && snapshot.dataAt !== snapshot.observedAt ? '<small>保留上次数据</small>' : ''}</td>
        <td>${escape(snapshot.rowsRead ?? '—')}${snapshot.sourceTotal == null ? '' : ' / ' + escape(snapshot.sourceTotal)}
          ${snapshot.pagesRead == null ? '' : `<small>读取 ${escape(snapshot.pagesRead)} 页</small>`}</td>
        </tr>`).join('')}</tbody></table></div></section>`;
  }

  function normalizeNotice(record) {
    if (record.item !== '公告' && !record.notice) return record;
    const stored = record.fields || {};
    const notice = record.notice || {};
    const body = notice.body || stored['公告正文'] || stored.noticeBody || stored.body || null;
    const date = record.occurredAt || notice.startTime || stored['开始时间'] || stored.startTime;
    const detailStatus = notice.detailStatus || stored['详情核验状态'] || stored.detailStatus;
    // 兼容已在运行的服务进程，它会把公告内容留在原始业务字段中。
    return {
      ...record,
      title: stored['公告标题'] || stored.title || notice.title ||
        (record.title !== record.item && record.title) || '公告标题待采集',
      status: body ? '正文已采集' : detailStatus === 'file-backed' ? '文件公告' : '正文待采集',
      occurredAt: typeof date === 'string' && /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?$/.test(date)
        ? date.replace(' ', 'T') + '+08:00' : date,
      sourceUrl: record.notice && record.sourceUrl ? record.sourceUrl : 'https://sso.geiwohuo.com/#/ssls/message',
      notice: {
        ...notice, body, detailStatus,
        type: notice.type || stored['公告类型'] || stored.type,
        tag: notice.tag || stored['公告标签'] || stored.tag,
        preview: notice.preview || stored['公告摘要'] || stored.noticePreview || stored.preview ||
          (body ? body.replace(/\s+/g, ' ').slice(0, 160) : null),
      },
    };
  }

  function recordRow(record) {
    const notice = record.notice;
    const caption = notice ? [...new Set([notice.type, notice.tag].filter(Boolean))].join(' · ') :
      [record.nativeId, record.item].filter(Boolean).join(' · ');
    const amount = record.amount == null ? '—' : [record.amount, record.currency].filter(value => value != null).join(' ');
    return `<tr${notice ? ' class="notice-record"' : ''}>
      <td><button class="btn btn-link record-link" type="button" data-record="${escape(record.id)}">${escape(record.title)}</button>
      ${caption ? `<small>${escape(caption)}</small>` : ''}
      ${notice?.preview ? `<small class="notice-preview">${escape(notice.preview)}</small>` : ''}</td>
      <td>${escape(record.status || '—')}</td><td>${escape(amount)}</td>
      <td>${time(record.occurredAt)}${record.observedAt ? `<small>采集 ${time(record.observedAt)}</small>` : ''}</td></tr>`;
  }

  function storeView(platform, store, params) {
    const group = platform.groups.find(item => item.id === params.get('group'));
    const query = params.get('q')?.trim().slice(0, 100) || '';
    const records = (store.records || []).filter(record => (!group || record.groupId === group.id)
      && [record.nativeId, record.item, record.title, record.status, JSON.stringify(record.fields || {})].join(' ').toLowerCase().includes(query.toLowerCase()));
    const descending = params.get('sort') !== 'old';
    const stamp = record => Date.parse(record.occurredAt || record.observedAt) || 0;
    records.sort((a, b) => descending ? stamp(b) - stamp(a) : stamp(a) - stamp(b));
    const pageSize = 10;
    const pageCount = Math.max(1, Math.ceil(records.length / pageSize));
    const page = Math.min(pageCount, Math.max(1, Number.parseInt(params.get('page'), 10) || 1));
    const scope = {platform: platform.id, store: store.id, group: group?.id};
    const pageLink = number => link({...scope, q: query, sort: params.get('sort'), page: number});
    const listReady = displayedStore === String(store.id);
    const snapshots = (store.snapshots || []).filter(snapshot => !group || snapshot.groupId === group.id);
    const allEmpty = snapshots.length > 0 && snapshots.every(snapshot => snapshot.status === 'empty');
    const noRows = query ? '没有匹配的记录。' : allEmpty ? '已采集的查询范围内没有记录。' : '本栏目暂未取得可展示的记录。';
    const summary = [storeSales(store), storeOrders(store)].map(metric => `
      <article class="metric card"><div class="card-body"><span>${escape(metric.title)}</span>
      <strong>${escape(metric.value)}</strong>${metric.note ? `<small>${escape(metric.note)}</small>` : ''}</div></article>`).join('');
    return `${heading(platform, store)}
      ${group ? '' : `<section class="metrics store-metrics" aria-label="店铺销售指标">${summary}</section>`}
      <section class="panel card"><div class="card-body sync-note"><div><strong>最近尝试</strong><p class="subtle">${time(store.sync.lastAttemptAt)} · ${escape(store.sync.message)}</p></div>
        <div><strong>最近取得数据</strong><p class="subtle">${time(store.sync.lastSuccessAt)}</p></div>
        <div><strong>下次计划</strong><p class="subtle">${store.sync.nextAt ? time(store.sync.nextAt) : '暂无计划'}</p></div></div></section>
      ${!group && platform.id === 'shein' ? sheinMetricPanel(store.sheinMetrics) : ''}
      ${group ? '' : highlightPanel([store], false)}
      <div class="dashboard-grid store-grid">
        <section class="panel card"><header class="panel-heading card-header"><h2 class="card-title">业务目录</h2></header>
          <nav class="card-body category-nav nav nav-pills" aria-label="业务目录">${navLink(storeLink(store), '全部记录', !group)}
          ${platform.groups.map(item => navLink(link({...scope, group: item.id}), item.title, item === group)).join('')}</nav></section>
        <section class="panel card"><header class="panel-heading card-header"><div><h2 class="card-title">${escape(group?.title || '全部记录')}</h2>
          ${group ? `<p class="subtle">${escape(group.items.join('、'))}</p>` : ''}</div></header>
          ${listReady ? `<form id="record-filter" class="card-body filters records-toolbar"><label>按单号、名称或状态搜索
            <input class="form-control" name="q" type="search" value="${escape(query)}" maxlength="100" placeholder="搜索业务明细"></label>
            <label>时间<select class="form-select" name="sort"><option value="">最新在前</option><option value="old" ${descending ? '' : 'selected'}>最早在前</option></select></label>
            <button class="btn btn-primary" type="submit">筛选</button></form>` : ''}
          ${records.length ? `<div class="table-scroll table-responsive" tabindex="0" aria-label="业务明细"><table class="table table-vcenter card-table">
            <thead><tr><th scope="col">记录</th><th scope="col">状态</th><th scope="col">原币金额</th><th scope="col">业务时间</th></tr></thead>
            <tbody>${records.slice((page - 1) * pageSize, page * pageSize).map(recordRow).join('')}</tbody></table></div>` :
              `<p class="card-body empty">${listReady ? noRows : detailError === String(store.id) ? '暂时无法读取店铺明细。' : '正在读取店铺明细…'}</p>`}
          ${records.length ? `<div class="card-footer pagination"><span>${records.length} 条已读取记录</span>
            ${page > 1 ? `<a class="page-link" href="${pageLink(page - 1)}">上一页</a>` : ''}
            <span>第 ${page} / ${pageCount} 页</span>
            ${page < pageCount ? `<a class="page-link" href="${pageLink(page + 1)}">下一页</a>` : ''}</div>` : ''}
        </section></div>
      ${sourcePanel(snapshots)}`;
  }

  function detail(record, store) {
    const notice = record.notice;
    const amount = decimal(record.amount);
    const shein = store.platform === 'shein';
    const quote = shein ? record.cnyConversion : data.quotes?.[record.currency];
    const rate = decimal(quote?.rate);
    const converted = shein ? formatConversion(quote) :
      amount !== null && rate !== null ? currency.format(cny(amount * rate)) : '—';
    const basis = converted === '—' || rate === null ? '当前无法折算' :
      ['1 ' + record.currency + ' = ' + quote.rate + ' CNY', quote.source || '来源报价', quote.quotedAt && time(quote.quotedAt)]
        .filter(Boolean).join(' · ');
    const displayed = value => value && typeof value === 'object' ? JSON.stringify(value) : String(value ?? '—');
    const noticePresentationFields = ['公告标题', 'title', '公告正文', 'noticeBody', 'body',
      '公告摘要', 'noticePreview', 'preview', '详情核验状态', 'detailStatus'];
    const fields = Object.entries(record.fields || {}).filter(([key]) => !notice || !noticePresentationFields.includes(key));
    const amountText = record.amount == null ? '—' : escape([record.amount, record.currency].filter(value => value != null).join(' '));
    const sourceLabel = notice ? '打开希音消息中心' : record.item;
    dialog.setAttribute('aria-labelledby', 'record-detail-title');
    dialog.querySelector('article').innerHTML = `<header class="dialog-header"><div><h2 id="record-detail-title">${escape(record.title)}</h2>
      <p class="subtle">${escape(store.name)} · ${sourceLink(sourceLabel, record.sourceUrl)}</p></div>
      <form method="dialog"><button class="btn btn-outline-secondary">关闭</button></form></header>
      ${notice ? `<section class="notice-content" aria-labelledby="notice-content-heading"><h3 id="notice-content-heading">公告正文</h3>
        ${notice.body ? `<p class="notice-body">${escape(notice.body)}</p>` :
          `<p class="subtle">${notice.detailStatus === 'file-backed' ?
            '原文为文件，可在希音消息中心查看。' : '正文暂未采集，可在希音消息中心查看。'}</p>
            ${notice.preview ? `<p class="notice-body">${escape(notice.preview)}</p>` : ''}`}</section>` : ''}
      <dl class="detail-list"><dt>${notice ? '公告时间' : '业务时间'}</dt><dd>${time(record.occurredAt)}</dd><dt>采集时间</dt><dd>${time(record.observedAt)}</dd>
      ${notice ? '' : `<dt>原币金额</dt><dd>${amountText}</dd>`}
      ${notice || record.amount == null ? '' : `<dt>人民币金额</dt><dd>${converted}</dd><dt>折算依据</dt><dd>${escape(basis)}</dd>`}
      ${fields.map(([key, value]) => `<dt>${escape(fieldLabels[key] || key)}</dt><dd>${escape(displayed(value))}</dd>`).join('')}</dl>`;
    dialog.showModal();
  }

  function getParams() {
    return new URLSearchParams(location.hash.slice(1));
  }

  function render() {
    if (!data) return;
    const params = getParams();
    const platform = data.platforms.find(item => item.id === params.get('platform'));
    const store = platform && data.stores.find(item => String(item.id) === params.get('store') && item.platform === platform.id);
    nav.innerHTML = navLink('#overview', '全店总览', !platform) + data.platforms.map(item =>
      navLink(link({platform: item.id}), item.name, item === platform)).join('');
    dashboard.innerHTML = store ? storeView(platform, store, params) : platform ? platformView(platform, params) : overview();
    dashboard.setAttribute('aria-busy', String(Boolean(store && displayedStore !== String(store.id) && detailError !== String(store.id))));
    document.title = `${store?.name || platform?.name || '全店总览'} · 融悦经营看板`;
    needsRender = false;
    dashboard.querySelector('#platform-filter select')?.addEventListener('change', event => {
      const mode = event.target.value;
      location.hash = new URLSearchParams(mode ? {platform: platform.id, mode} : {platform: platform.id}).toString();
    });
    dashboard.querySelector('#record-filter')?.addEventListener('submit', event => {
      event.preventDefault();
      const form = new FormData(event.target);
      params.delete('page');
      for (const key of ['q', 'sort']) {
        const value = form.get(key).trim();
        if (value) params.set(key, value);
        else params.delete(key);
      }
      location.hash = params.toString();
    });
    dashboard.querySelectorAll('[data-record]').forEach(button => button.addEventListener('click', () => {
      const record = store.records.find(item => String(item.id) === button.dataset.record);
      if (record) detail(record, store);
    }));
  }

  function redrawWhenIdle() {
    if (needsRender && !dialog.open && !document.activeElement?.closest('#record-filter, #platform-filter')) render();
  }

  async function refresh() {
    const store = getParams().get('store') || '';
    if (request?.store === store) return;
    request?.controller.abort();
    const controller = new AbortController();
    request = {store, controller};
    try {
      const url = new URL('/api/rongyue/dashboard', location.href);
      if (store) url.searchParams.set('store', store);
      const response = await fetch(url, {signal: controller.signal, cache: 'no-store'});
      if (!response.ok) throw new Error('经营数据暂时无法读取');
      const next = await response.json();
      if (controller.signal.aborted) return;
      if (!Array.isArray(next.platforms) || !Array.isArray(next.stores)) throw new Error('经营数据格式有误');
      for (const store of next.stores) {
        if (store.platform === 'shein' && Array.isArray(store.records)) store.records = store.records.map(normalizeNotice);
      }
      dateTime = new Intl.DateTimeFormat('zh-CN', {...dateOptions, timeZone: next.timeZone || 'Asia/Shanghai'});
      next.quotes ||= {};
      if (JSON.stringify(data) !== JSON.stringify(next) || displayedStore !== store) {
        data = next;
        displayedStore = store;
        needsRender = true;
      }
      detailError = undefined;
      connection.className = 'badge status status-success';
      connection.textContent = next.scheduled ? '本机数据 · 每小时采集' : '本机经营数据';
      redrawWhenIdle();
    } catch {
      if (controller.signal.aborted) return;
      connection.className = 'badge status status-failed';
      connection.textContent = data ? '读取中断 · 保留已显示数据' : '暂时无法读取经营数据';
      if (data) {
        detailError = store;
        needsRender = displayedStore !== store;
        redrawWhenIdle();
      } else {
        dashboard.innerHTML = '<p class="empty">请确认工作台服务正在运行。 <button type="button" class="btn btn-outline-secondary" id="dashboard-retry">重新读取</button></p>';
        dashboard.querySelector('#dashboard-retry').addEventListener('click', refresh);
      }
      dashboard.setAttribute('aria-busy', 'false');
    } finally {
      if (request?.controller === controller) request = undefined;
    }
  }

  window.addEventListener('hashchange', () => {
    if (dialog.open) dialog.close();
    render();
    dashboard.focus();
    window.scrollTo(0, 0);
    const store = getParams().get('store') || '';
    if (displayedStore !== store || (request && request.store !== store)) refresh();
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  dashboard.addEventListener('focusout', () => setTimeout(redrawWhenIdle, 0));
  dialog.addEventListener('close', redrawWhenIdle);
  setInterval(() => { if (!document.hidden) refresh(); }, 60_000);
  refresh();
})();
