/** 仅读取调用方已定位的商家中心详情区域。 */
export function readSheinDetail(root) {
  const tableSelector = 'table, [role="table"], [role="grid"], .loom-table-wrapper';
  const titleSelector = 'h1, h2, h3, h4, h5, h6, [role="heading"], legend, .soui-modal-title, .soui-drawer-title, .ant-modal-title, .ant-drawer-title';
  const controls = 'form, input, textarea, select, button, [role="button"], [contenteditable], script, style, iframe';
  const privateLabel = /^(?:登录账号|登录账户|账号密码|登录密码|密码|(?:安全|短信|手机|邮箱)?验证码|(?:授权|访问)令牌|(?:API\s*|证书|访问|应用)?(?:私钥|密钥)|access[ _-]?token|refresh[ _-]?token|session[ _-]?token|api[ _-]?key|app[ _-]?secret|access[ _-]?key[ _-]?secret|private[ _-]?key)(?=\s|[:：]|$)/i;
  const visible = node => {
    if (!node?.getClientRects().length) return false;
    const style = getComputedStyle(node);
    return style.visibility === 'visible' && style.opacity !== '0';
  };
  const nodes = (parent, selector) => [...(parent?.querySelectorAll(selector) || [])].filter(visible);
  const rawText = node => node?.innerText?.trim() || '';
  const route = location.hash.startsWith('#/') ? location.hash.slice(1).split(/[?#]/)[0] : location.pathname;

  function cleanText(text) {
    const cleared = text.replace(/-----BEGIN (?:[A-Z ]*PRIVATE KEY|CERTIFICATE(?: REQUEST)?)-----[\s\S]*?(?:-----END [A-Z ]+-----|$)/gi, '');
    const parts = [];
    let skipValue = false;
    for (const line of cleared.split('\n')) {
      const trimmed = line.trim();
      const label = trimmed.match(privateLabel);
      if (label) {
        skipValue = !trimmed.slice(label[0].length).replace(/^\s*[:：]\s*/, '').trim();
      } else if (skipValue) {
        if (trimmed) skipValue = false;
      } else {
        parts.push(line.replace(/((?:https?:\/\/|\/\/|\/)\S*?)[?][^\s<>"()]+/gi, '$1'));
      }
    }
    return parts.join('\n').trim();
  }

  function readText(element, excluded) {
    const parts = [];
    function collect(node) {
      if (node.matches(excluded)) return;
      if (!visible(node) && getComputedStyle(node).display !== 'contents') return;
      if (!node.querySelector(excluded)) {
        const value = rawText(node);
        if (value) parts.push(value);
        return;
      }
      for (const child of node.childNodes) {
        if (child.nodeType === Node.ELEMENT_NODE) collect(child);
        else if (child.nodeType === Node.TEXT_NODE && child.textContent.trim()) parts.push(child.textContent.trim());
      }
    }
    if (element) collect(element);
    return parts.join('\n');
  }

  const isVisible = visible(root);
  const rawLines = rawText(root).split('\n').map(line => line.trim());
  const verification = /^(?:请完成(?:安全|滑动|身份)?验证|安全验证|身份验证|滑动验证|请重新登录|请先登录|访问过于频繁|请求过于频繁)(?:\s*[。！!：:]\s*)?$/;
  const verificationRequired = nodes(document, 'input[type="password"]').length > 0 || rawLines.some(line => verification.test(line));
  const loading = nodes(root, '[aria-busy="true"], .soui-spin-spinning, .ant-spin-spinning, [class*="style__spinner--"]').length > 0 ||
    rawLines.some(line => /^(?:数据)?加载中(?:…|\.{3})?$/.test(line));
  const state = { visible: isVisible, loading, verificationRequired,
    empty: rawLines.some(line => /^(?:暂无(?:相关)?(?:数据|明细|记录|结果)|没有数据|无数据)$/.test(line)) };
  if (!isVisible || verificationRequired) return { title: '', route, sectionText: '', headings: [], tables: [], groups: [], state };

  const contentExclusions = `${controls}, ${tableSelector}, nav, [role="navigation"], .soui-pagination, .ant-pagination`;
  const labels = nodes(root, titleSelector).filter(node => !node.closest(tableSelector));
  const headings = labels.map(node => cleanText(rawText(node))).filter(Boolean);
  const title = headings[0] || cleanText(root.getAttribute('aria-label') || '');
  const sectionText = cleanText(readText(root, contentExclusions));

  function readCell(element, header) {
    const text = readText(element, controls);
    const privateName = text.trim().match(privateLabel)?.[0];
    return {
      text: privateName ? (header ? privateName : null) : cleanText(text),
      colSpan: Number(element.colSpan || element.getAttribute('aria-colspan')) || 1,
      rowSpan: Number(element.rowSpan || element.getAttribute('aria-rowspan')) || 1,
      header,
    };
  }

  const tableEntries = nodes(root, tableSelector).filter(node =>
    node.matches('table, .loom-table-wrapper') || !node.querySelector('table'));
  const tables = tableEntries.flatMap(element => {
    const headerRows = [];
    const bodyRows = [];
    const footerRows = [];
    const rows = nodes(element, 'tr, [role="row"], .loom-table-head-row, .loom-table-body .loom-table-row');
    for (const row of rows) {
      if (row.closest(tableSelector) !== element) continue;
      const isFooter = Boolean(row.closest('tfoot'));
      const columns = row.matches('.loom-table-head-row') ? nodes(row, '.loom-table-head-cell').filter(node =>
        !node.querySelector('.loom-table-head-cell')) : [...row.children].filter(node =>
        visible(node) && node.matches('td, th, [role="cell"], [role="gridcell"], [role="columnheader"], [role="rowheader"], .loom-table-cell'));
      if (!columns.length) continue;
      const isHeader = !isFooter && (row.matches('.loom-table-head-row') || Boolean(row.closest('thead')) ||
        columns.every(node => node.matches('th, [role="columnheader"]')));
      const target = isFooter ? footerRows : isHeader ? headerRows : bodyRows;
      target.push({ cells: columns.map(node => readCell(node, isHeader)) });
    }
    if (!headerRows.length && !bodyRows.length && !footerRows.length) return [];
    return [{ element, heading: cleanText(rawText(element.caption) || element.getAttribute('aria-label') || ''), headerRows, bodyRows, footerRows }];
  });

  const consumed = new Set();
  const components = new Map();
  for (const table of tables) {
    const parent = table.element.closest('.so-table, .soui-table-container, .ant-table-container, .arco-table-content-inner');
    if (!parent) continue;
    const parts = components.get(parent) || [];
    parts.push(table);
    components.set(parent, parts);
  }
  const width = row => row?.cells.reduce((total, value) => total + value.colSpan, 0);
  for (const parts of components.values()) {
    if (parts.length !== 2) continue;
    const [header, body] = parts;
    if (!header.headerRows.length || header.bodyRows.length || header.footerRows.length || body.headerRows.length || !body.bodyRows.length) continue;
    if (!width(header.headerRows[0]) || width(header.headerRows[0]) !== width(body.bodyRows[0])) continue;
    body.headerRows = header.headerRows;
    body.heading ||= header.heading;
    consumed.add(header);
  }

  function visitColumns(rows, visit) {
    const occupied = new Map();
    rows.forEach(({ cells }, line) => {
      let column = 0;
      for (const cell of cells) {
        while ((occupied.get(column) ?? 0) > line) column++;
        const indices = Array.from({ length: cell.colSpan }, (_, index) => column + index);
        visit(cell, indices);
        for (const index of indices) occupied.set(index, line + cell.rowSpan);
        column += cell.colSpan;
      }
    });
  }

  const logicalTables = tables.filter(table => !consumed.has(table));
  for (const table of logicalTables) {
    const hiddenColumns = new Set();
    visitColumns(table.headerRows, (cell, indices) => {
      if (cell.text && privateLabel.test(cell.text)) for (const index of indices) hiddenColumns.add(index);
    });
    for (const rows of [table.bodyRows, table.footerRows]) visitColumns(rows, (cell, indices) => {
      if (indices.some(index => hiddenColumns.has(index))) cell.text = null;
    });
  }

  const groupSelector = 'section, article, fieldset, [role="region"], dl, .soui-card, .ant-descriptions';
  const groups = nodes(root, groupSelector).filter(node => !node.closest(tableSelector) && !node.closest(controls)).flatMap(node => {
    const heading = cleanText(node.getAttribute('aria-label') || rawText(node.querySelector(titleSelector)));
    const text = cleanText(readText(node, contentExclusions));
    const tableIndexes = logicalTables.flatMap(({ element }, index) => node.contains(element) ? [index] : []);
    return heading || text || tableIndexes.length ? [{ heading, text, tableIndexes }] : [];
  });

  return { title, route, sectionText, headings, tables: logicalTables.map(({ element, ...table }) => table), groups, state };
}
