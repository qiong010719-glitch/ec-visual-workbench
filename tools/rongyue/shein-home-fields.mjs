export function readSheinHomeRecords(main) {
  const labels = ['成交金额', '支付人数', '商详访客', '销量'];
  const visible = node => Boolean(node.getClientRects().length);
  const lines = node => node.innerText.split('\n').map(line => line.trim()).filter(Boolean);
  const records = [...main.querySelectorAll('.s-dashboard-item')].filter(visible).flatMap(card => {
    const [label, value, comparisonPeriod, changeText] = lines(card);
    if (!labels.includes(label) || !/\d/.test(value ?? '')) return [];
    const panel = card.parentElement?.parentElement?.parentElement;
    const sourceTime = panel?.innerText.match(/更新时间[：:]\s*(\d{4}[/-]\d{2}[/-]\d{2}\s+\d{2}:\d{2}:\d{2})/)?.[1] ?? null;
    const comparingToday = comparisonPeriod === '较昨日此时';
    return [{
      label, value, sourceTime, period: comparingToday ? '当日累计至平台更新时间' : null,
      statDate: comparingToday ? sourceTime?.slice(0, 10).replaceAll('/', '-') ?? null : null,
      comparisonPeriod: comparingToday ? comparisonPeriod : null,
      changeText: comparingToday && /^[+\-−]?\d+(?:\.\d+)?%$/.test(changeText ?? '') ? changeText : null,
    }];
  });
  const tasks = [...main.querySelectorAll('[class*="moduleContent"]')].find(node =>
    visible(node) && node.querySelector('[class*="cardItemTitle"]'));
  const todo = [...(tasks?.children ?? [])].flatMap(group => {
    const title = group.querySelector('[class*="cardItemTitle"]')?.innerText.trim();
    const items = group.querySelector('[class*="cardItemWrap"]')?.children;
    return [...(items ?? [])].filter(visible).flatMap(card => {
      const [label, raw] = lines(card);
      if (!title || !label || !/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(raw ?? '')) return [];
      const count = Number(raw.replaceAll(',', ''));
      return Number.isSafeInteger(count) ? [{ kind: 'shein_home_todo', name: label, category: title, count }] : [];
    });
  });
  return { records, todo };
}

export async function collectSheinHome(page) {
  const main = page.locator('main:visible').last();
  await main.getByText('实时数据', { exact: true }).first().waitFor({ timeout: 18000 });
  await main.getByText(/更新时间[：:]/).first().waitFor({ timeout: 12000 }).catch(() => {});
  const { records, todo } = await main.evaluate(readSheinHomeRecords);
  const modules = [
    {
      title: '首页实时数据', status: records.length ? 'partial' : 'unverified',
      note: records.length ? '保存平台统计日、更新时间和较昨日此时变化，首页逐时曲线未获授权' : '实时卡片没有可核对的数值',
      records,
    },
    {
      title: '首页待办', status: todo.length ? 'partial' : 'unverified',
      note: todo.length ? '已读首页可见的待办分类、事项及数量，逐条业务单据另按对应模块核对' : '未确认待办卡片和可用数量',
      records: todo,
    },
  ];
  return modules.map(module => ({
    code: 'SH01', path: '/home', ...module, fields: [...new Set(module.records.flatMap(Object.keys))],
  }));
}
