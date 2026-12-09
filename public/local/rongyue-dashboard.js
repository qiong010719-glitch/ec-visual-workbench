(() => {
  const sample = window.RongyueDashboardSample;
  const dashboard = document.querySelector('#dashboard');
  const nav = document.querySelector('#platform-nav');
  const dialog = document.querySelector('#record-detail');
  const statusLabels = {success: '同步成功', partial: '部分成功', failed: '同步失败'};
  const dateTime = new Intl.DateTimeFormat('zh-CN', {
    timeZone: sample.timeZone, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  });
  const integer = new Intl.NumberFormat('zh-CN');
  const currency = new Intl.NumberFormat('zh-CN', {style: 'currency', currency: 'CNY'});
  const time = value => value ? dateTime.format(new Date(value)) : '暂无成功记录';
  const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[char]));
  const link = params => {
    const query = new URLSearchParams(Object.entries(params).filter(([, value]) => value));
    return query.size ? '#' + escape(query.toString()) : '#overview';
  };

  // 对样例金额和报价先用十进制定点数相乘，汇总后舍入到人民币分。
  const scale = 1_000_000n;
  function decimal(value) {
    const [whole, fraction = ''] = value.replace(/^-/, '').split('.');
    const units = BigInt(whole) * scale + BigInt(fraction.padEnd(6, '0'));
    return value.startsWith('-') ? -units : units;
  }

  function roundedCents(value) {
    const divisor = scale * scale / 100n;
    const absolute = value < 0 ? -value : value;
    return Number((absolute + divisor / 2n) / divisor) * (value < 0 ? -1 : 1);
  }

  function sales(stores) {
    let amount = 0n;
    let covered = 0;
    const missing = new Set();
    for (const store of stores) {
      if (store.metrics.sales == null) continue;
      const quote = sample.quotes[store.currency];
      if (!quote) {
        missing.add(store.currency);
        continue;
      }
      covered++;
      amount += decimal(store.metrics.sales) * decimal(quote.rate);
    }
    return {amount: roundedCents(amount) / 100, covered, missing: [...missing]};
  }

  const status = store => `<span class="badge status status-${escape(store.sync.status)}">${escape(statusLabels[store.sync.status])}</span>`;
  const storeLink = store => link({platform: store.platform, store: store.id});
  const knownTotal = (stores, key) => {
    const observed = stores.filter(store => store.metrics[key] != null);
    return observed.length ? integer.format(observed.reduce((total, store) => total + store.metrics[key], 0)) : '—';
  };
  const coverageText = (total, count) => count ?
    `已折算 ${total.covered}/${count} 家店${total.missing.length ? ' · 缺少 ' + total.missing.join('、') + ' 报价' : ''}` : '暂无样例快照';

  function heading(platform, store) {
    const title = store?.name || platform?.name || '全店经营总览';
    return `<nav class="breadcrumb" aria-label="当前位置"><a href="#overview">全店总览</a>
      ${platform ? `<span>›</span><a href="${link({platform: platform.id})}">${escape(platform.name)}</a>` : ''}
      ${store ? `<span>›</span><span aria-current="page">${escape(store.name)}</span>` : ''}</nav>
      <header class="page-heading"><div><h1>${escape(title)}</h1><p class="meta">${store ?
        escape(`${store.site} · ${store.mode} · ${store.currency}`) :
        `统计区间 ${time(sample.periodStart)} 至 ${time(sample.asOf)} · 北京时间`}</p></div>
        ${store ? status(store) : ''}</header>`;
  }

  function metrics(stores, planned) {
    const total = sales(stores);
    const lastSuccess = stores.filter(store => store.sync.lastSuccessAt).length;
    const counts = key => stores.filter(store => store.metrics[key] != null).length;
    return `<section class="metrics" aria-label="关键指标">
      <article class="metric card"><div class="card-body"><span>折算销售额</span><strong>${total.covered ? currency.format(total.amount) : '—'}</strong><small>${escape(coverageText(total, stores.length))}</small></div></article>
      <article class="metric card"><div class="card-body"><span>销售订单</span><strong>${knownTotal(stores, 'orders')}</strong><small>覆盖 ${counts('orders')} 家店</small></div></article>
      <article class="metric card"><div class="card-body"><span>异常待查</span><strong>${knownTotal(stores, 'alerts')}</strong><small>覆盖 ${counts('alerts')} 家店</small></div></article>
      <article class="metric card"><div class="card-body"><span>店铺样本</span><strong>${stores.length} / ${planned}</strong><small>${lastSuccess} 家有成功快照</small></div></article>
    </section>`;
  }

  function storeRows(stores) {
    return stores.map(store => `<tr><td><a class="store-link" href="${storeLink(store)}">${escape(store.name)}</a>
      <small>${escape(store.mode)} · ${escape(store.site)}</small></td>
      <td>${status(store)}</td><td>${store.metrics.sales == null ? '—' : escape(store.metrics.sales + ' ' + store.currency)}</td>
      <td>${knownTotal([store], 'orders')}</td><td>${time(store.sync.lastSuccessAt)}</td></tr>`).join('');
  }

  function storeTable(stores) {
    return `<div class="table-scroll table-responsive" tabindex="0" aria-label="店铺列表"><table class="table table-vcenter card-table">
      <thead><tr><th scope="col">店铺</th><th scope="col">同步状态</th><th scope="col">原币销售额</th>
      <th scope="col">订单</th><th scope="col">上次成功</th></tr></thead><tbody>${storeRows(stores)}</tbody></table></div>`;
  }

  function overview() {
    const comparison = sample.platforms.map(platform => {
      const stores = sample.stores.filter(store => store.platform === platform.id);
      return {platform, total: sales(stores), count: stores.length};
    });
    const largest = Math.max(1, ...comparison.map(row => row.total.amount));
    return `${heading()}${metrics(sample.stores, sample.platforms.reduce((sum, platform) => sum + platform.storeCount, 0))}
      <div class="dashboard-grid">
        <section class="panel card"><header class="panel-heading card-header"><div><h2 class="card-title">四平台销售概况</h2><p class="subtle">人民币 · 按样例报价折算</p></div></header>
          <div class="card-body platform-compare">${comparison.map(({platform, total, count}) => `
            <a class="platform-row" href="${link({platform: platform.id})}">
              <span class="platform-name"><strong>${escape(platform.name)}</strong><small>${count} / ${platform.storeCount} 家店铺</small></span>
              <span class="chart-track progress" aria-hidden="true"><span class="progress-bar" style="width:${Math.max(0, total.amount) / largest * 100}%"></span></span>
              <span><strong>${total.covered ? currency.format(total.amount) : '—'}</strong><small>${escape(coverageText(total, count))}</small></span>
            </a>`).join('')}</div>
        </section>
        <section class="panel card"><header class="panel-heading card-header"><h2 class="card-title">同步状态</h2></header>
          <ul class="branch-list list-group list-group-flush">${sample.stores.filter(store => store.sync.status !== 'success').map(store => `
            <li class="list-group-item"><a href="${storeLink(store)}"><strong>${escape(store.name)}</strong>${status(store)}
              <small>${escape(store.sync.message)}</small></a></li>`).join('')}</ul></section>
      </div>
      <section class="panel card"><header class="panel-heading card-header"><h2 class="card-title">店铺快照</h2></header>${storeTable(sample.stores)}</section>`;
  }

  function platformView(platform, params) {
    const stores = sample.stores.filter(store => store.platform === platform.id);
    const modes = [...new Set(stores.map(store => store.mode))];
    const selected = modes.includes(params.get('mode')) ? params.get('mode') : '';
    const visible = selected ? stores.filter(store => store.mode === selected) : stores;
    return `${heading(platform)}${metrics(visible, selected ? visible.length : platform.storeCount)}
      <section class="panel card"><header class="panel-heading card-header"><h2 class="card-title">店铺列表</h2>
        ${modes.length > 1 ? `<form class="filters" id="platform-filter"><label>托管模式
          <select class="form-select" name="mode"><option value="">全部</option>${modes.map(mode =>
            `<option ${selected === mode ? 'selected' : ''}>${escape(mode)}</option>`).join('')}</select></label></form>` : ''}</header>
        ${storeTable(visible)}</section>
      <section class="panel card"><header class="panel-heading card-header"><div><h2 class="card-title">平台业务范围</h2><p class="subtle">打开店铺查看对应栏目和样例明细。</p></div></header>
        <ul class="branch-list list-group list-group-flush">${platform.groups.map(group => `<li class="list-group-item"><strong>${escape(group.title)}</strong>
          <small>${escape(group.items.join('、'))}</small></li>`).join('')}</ul></section>`;
  }

  function storeView(platform, store, params) {
    const group = platform.groups.find(item => item.id === params.get('group'));
    const query = params.get('q')?.trim().slice(0, 100) || '';
    const records = store.records.filter(record => (!group || record.groupId === group.id)
      && [record.id, record.item, record.title, record.status].join(' ').toLowerCase().includes(query.toLowerCase()));
    const descending = params.get('sort') !== 'old';
    records.sort((a, b) => descending ? b.occurredAt.localeCompare(a.occurredAt) : a.occurredAt.localeCompare(b.occurredAt));
    const pageSize = 5;
    const pageCount = Math.max(1, Math.ceil(records.length / pageSize));
    const page = Math.min(pageCount, Math.max(1, Number.parseInt(params.get('page'), 10) || 1));
    const scope = {platform: platform.id, store: store.id, group: group?.id};
    const pageLink = number => link({...scope, q: query, sort: params.get('sort'), page: number});
    return `${heading(platform, store)}
      <section class="panel card"><div class="card-body sync-note"><div><strong>最近同步</strong><p class="subtle">${time(store.sync.lastAttemptAt)} · ${escape(store.sync.message)}</p></div>
        <div><strong>上次成功</strong><p class="subtle">${time(store.sync.lastSuccessAt)}</p></div>
        <div><strong>下次计划</strong><p class="subtle">${store.sync.nextAt ? time(store.sync.nextAt) : '暂无计划'}</p></div></div></section>
      <div class="dashboard-grid store-grid">
        <section class="panel card"><header class="panel-heading card-header"><h2 class="card-title">业务目录</h2></header>
          <nav class="card-body category-nav nav nav-pills" aria-label="业务目录">${navLink(storeLink(store), '全部记录', !group)}
          ${platform.groups.map(item => navLink(link({...scope,group: item.id}), item.title, item === group)).join('')}</nav></section>
        <section class="panel card"><header class="panel-heading card-header"><div><h2 class="card-title">${escape(group?.title || '全部记录')}</h2>
          ${group ? `<p class="subtle">${escape(group.items.join('、'))}</p>` : ''}</div></header>
          <form id="record-filter" class="card-body filters records-toolbar"><label>按单号、名称或状态搜索
            <input class="form-control" name="q" type="search" value="${escape(query)}" maxlength="100" placeholder="搜索样例明细"></label>
            <label>发生时间<select class="form-select" name="sort"><option value="">最新在前</option><option value="old" ${descending ? '' : 'selected'}>最早在前</option></select></label>
            <button class="btn btn-primary" type="submit">筛选</button></form>
          ${records.length ? `<div class="table-scroll table-responsive" tabindex="0" aria-label="业务明细"><table class="table table-vcenter card-table">
            <thead><tr><th scope="col">记录</th><th scope="col">状态</th><th scope="col">原币金额</th><th scope="col">发生时间</th></tr></thead>
            <tbody>${records.slice((page - 1) * pageSize, page * pageSize).map(record => `<tr>
              <td><button class="btn btn-link record-link" type="button" data-record="${escape(record.id)}">${escape(record.title)}</button>
              <small>${escape(record.id)} · ${escape(record.item)}</small></td><td>${escape(record.status)}</td>
              <td>${record.amount == null ? '—' : escape(record.amount + ' ' + record.currency)}</td><td>${time(record.occurredAt)}</td></tr>`).join('')}</tbody></table></div>`
            : `<p class="card-body empty">${query ? '没有匹配的样例记录。' : '本栏目暂无样例明细，真实数据状态待接入后确认。'}</p>`}
          <div class="card-footer pagination"><span>${records.length} 条样例记录</span>
            ${page > 1 ? `<a class="page-link" href="${pageLink(page - 1)}">上一页</a>` : ''}
            <span>第 ${page} / ${pageCount} 页</span>
            ${page < pageCount ? `<a class="page-link" href="${pageLink(page + 1)}">下一页</a>` : ''}</div>
        </section></div>`;
  }

  function detail(record, store) {
    const quote = sample.quotes[record.currency];
    const hasAmount = record.amount != null;
    const converted = hasAmount && quote ? currency.format(roundedCents(decimal(record.amount) * decimal(quote.rate)) / 100) : '—';
    dialog.querySelector('article').innerHTML = `<header class="dialog-header"><div><h2 id="record-detail-title">${escape(record.title)}</h2>
      <p class="subtle">${escape(store.name)} · ${escape(record.item)}</p></div><form method="dialog"><button class="btn btn-outline-secondary">关闭</button></form></header>
      <dl class="detail-list"><dt>编号</dt><dd>${escape(record.id)}</dd><dt>状态</dt><dd>${escape(record.status)}</dd>
      <dt>发生时间</dt><dd>${time(record.occurredAt)}</dd>
      <dt>原币金额</dt><dd>${hasAmount ? escape(record.amount + ' ' + record.currency) : '—'}</dd>
      <dt>人民币金额</dt><dd>${converted}</dd>
      <dt>折算依据</dt><dd>${hasAmount ? (quote ? escape(`1 ${record.currency} = ${quote.rate} CNY · ${quote.source} · ${time(quote.quotedAt)}`) : '缺少该币种的样例报价') : '此记录无金额'}</dd></dl>`;
    dialog.showModal();
  }

  function navLink(href, label, active) {
    return `<a class="nav-link${active ? ' active' : ''}" href="${href}" ${active ? 'aria-current="page"' : ''}>${escape(label)}</a>`;
  }

  function render() {
    if (dialog.open) dialog.close();
    const params = new URLSearchParams(location.hash.slice(1));
    const platform = sample.platforms.find(item => item.id === params.get('platform'));
    const store = platform && sample.stores.find(item => item.id === params.get('store') && item.platform === platform.id);
    nav.innerHTML = navLink('#overview', '全店总览', !platform) + sample.platforms.map(item =>
      navLink(link({platform: item.id}), item.name, item === platform)).join('');
    dashboard.innerHTML = store ? storeView(platform, store, params) : platform ? platformView(platform, params) : overview();
    document.title = `${store?.name || platform?.name || '全店总览'} · 融悦经营看板`;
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
      const record = store.records.find(item => item.id === button.dataset.record);
      if (record) detail(record, store);
    }));
  }

  window.addEventListener('hashchange', () => {
    render();
    dashboard.focus();
    window.scrollTo(0, 0);
  });
  render();
})();
