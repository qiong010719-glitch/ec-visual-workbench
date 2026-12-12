/** 在商家中心页面中读取可见的表格、卡片和页面状态。 */
export function captureSheinArchiveView({ expectedPath, includeSectionText = false } = {}) {
  const visible = element => Boolean(element?.getClientRects().length &&
    getComputedStyle(element).visibility === 'visible' && getComputedStyle(element).opacity !== '0');
  const elements = (container, selector) => [...(container?.querySelectorAll(selector) || [])].filter(visible);
  const textOf = element => element?.innerText?.trim() || '';
  const credentialLabel = /^(?:密码|登录密码|账号密码|登录账号|登录账户|店铺ID|商家ID|授权令牌|访问令牌|验证码|短信验证码|手机验证码|邮箱验证码|安全验证码|access[ _-]?token|refresh[ _-]?token|session[ _-]?token|api[ _-]?key)(?:\s*[:：]?[\s]*$|\s*[:：])/i;
  function businessText(text, extraPrivateLabel) {
    const lines = [];
    let skipValue = false;
    for (const line of text.split('\n')) {
      const trimmed = line.trim();
      const privateLabel = extraPrivateLabel && trimmed.match(extraPrivateLabel);
      if (privateLabel || credentialLabel.test(trimmed)) {
        const value = privateLabel ? trimmed.slice(privateLabel[0].length).replace(/^\s*[:：]\s*/, '').trim() : '';
        skipValue = !value && !/[:：]\s*\S/.test(line);
      } else if (skipValue) {
        if (line.trim()) skipValue = false;
      } else {
        lines.push(line.replace(/(https?:\/\/[^\s?#]+)[?#][^\s]*/gi, '$1'));
      }
    }
    return lines.join('\n').trim();
  }
  const route = location.hash.startsWith('#/') ? location.hash.substring(1).split('?')[0] : location.pathname;
  const main = elements(document, 'main, [role="main"]').at(-1) || null;
  const pathMatches = !expectedPath || route === expectedPath;
  const visibleDialogs = elements(document, '[role="dialog"], [role="alertdialog"]');
  const verificationMessage = /^(?:请完成(?:安全|身份|滑动)?验证|安全验证|身份验证|滑动验证|请重新登录|请先登录|访问过于频繁|请求过于频繁)(?:\s*[。！!：:]\s*)?$/;
  const hasVerificationText = content => content.split('\n').some(line => verificationMessage.test(line.trim()));
  const verificationRequired = elements(document, 'input[type="password"]').length > 0 ||
    visibleDialogs.some(dialog => hasVerificationText(textOf(dialog))) || hasVerificationText(textOf(main));
  const content = main && pathMatches && !verificationRequired ? main : null;
  const text = textOf(content);
  const lines = text.split('\n').map(line => line.trim());
  const empty = lines.some(line => /^(?:暂无(?:相关)?(?:数据|记录|结果|订单)|没有数据|无数据|未查询到(?:数据|记录|订单))$/.test(line));
  const loading = elements(content, '[aria-busy="true"], .soui-spin-spinning, .ant-spin-spinning').length > 0 ||
    lines.some(line => /^(?:数据)?加载中(?:…|\.{3})?$/.test(line));

  function cleanUrl(href) {
    if (!href || href.startsWith('javascript:')) return null;
    let url;
    try { url = new URL(href, location.href); } catch { return null; }
    if (url.origin !== location.origin || url.protocol !== 'https:') return null;
    const hash = url.hash.startsWith('#/') ? url.hash.split('?')[0] : '';
    if (/^\/(?:login|auth)\b/i.test(url.pathname) || /^#\/(?:login|auth)\b/i.test(hash)) return null;
    return url.origin + url.pathname + hash;
  }

  function headingOf(element) {
    const group = element.closest('section, article, [role="region"], .soui-card');
    const heading = group?.querySelector('h1, h2, h3, h4, [role="heading"], .soui-card-title');
    return businessText(element.getAttribute('aria-label') || textOf(heading));
  }

  const tableSelector = 'table, [role="table"], [role="grid"]';
  function readSectionText(root) {
    if (!root) return '';
    const excluded = [tableSelector, 'form, label, input, textarea, select, button, nav, aside',
      '[role="button"], [role="navigation"], [role="menu"], [role="menubar"], [role="tablist"], [role="dialog"], [role="alertdialog"]',
      '.soui-pagination, .ant-pagination, .soui-menu, .ant-menu, iframe, script, style'].join(', ');
    const privateLabel = /^(?:(?:证书)?私钥|证书密钥|(?:API\s*|访问|签名|应用|登录)?(?:密钥|口令|密码)|Access\s*Key\s*Secret|Secret\s*Key|API\s*Key|App\s*Secret|Private\s*Key)(?=\s|[:：]|$)/i;
    const parts = [];
    function collect(element) {
      if (element.matches(excluded)) return;
      const style = getComputedStyle(element);
      if (!visible(element) && style.display !== 'contents') return;
      if (!element.querySelector(excluded)) {
        const value = textOf(element);
        if (value) parts.push(value);
        return;
      }
      for (const child of element.childNodes) {
        if (child.nodeType === Node.ELEMENT_NODE) collect(child);
        else if (child.nodeType === Node.TEXT_NODE && child.textContent.trim()) parts.push(child.textContent.trim());
      }
    }
    collect(root);
    const text = parts.join('\n').replace(/-----BEGIN (?:[A-Z ]*PRIVATE KEY|CERTIFICATE(?: REQUEST)?)-----[\s\S]*?(?:-----END [A-Z ]+-----|$)/gi, '');
    return businessText(text, privateLabel);
  }

  const orderWrapperSelector = '.pfm-table-wrapper';
  const tableElements = elements(content, tableSelector).filter(table =>
    table.matches('table') || !table.querySelector('table'));

  function readTable(table) {
    const rows = elements(table, 'tr, [role="row"]').filter(row => row.closest(tableSelector) === table);
    const headerRows = [];
    const bodyRows = [];
    const footerRows = [];
    const excludedColumns = new Set();
    for (const row of rows) {
      const cells = [...row.children].filter(cell => cell.matches('td, th, [role="cell"], [role="gridcell"], [role="columnheader"], [role="rowheader"]') && visible(cell));
      if (!cells.length) continue;
      const isFooter = Boolean(row.closest('tfoot'));
      const isHeader = !isFooter && (Boolean(row.closest('thead')) || cells.every(cell => cell.matches('th, [role="columnheader"]')));
      let column = 0;
      const values = cells.map(cell => {
        const colSpan = Number(cell.colSpan || cell.getAttribute('aria-colspan')) || 1;
        const rowSpan = cell.rowSpan ?? (Number(cell.getAttribute('aria-rowspan')) || 1);
        const value = textOf(cell);
        const protectedValue = credentialLabel.test(value);
        if (isHeader && protectedValue) {
          for (let offset = 0; offset < colSpan; offset++) excludedColumns.add(column + offset);
        }
        const redacted = !isHeader && (protectedValue || Array.from({ length: colSpan }, (_, index) => index + column).some(index => excludedColumns.has(index)));
        column += colSpan;
        const text = isHeader && protectedValue ? value.split(/[:：]/)[0].trim() : businessText(value);
        return { text: redacted ? null : text, colSpan, rowSpan,
          header: isHeader || cell.matches('th, [role="rowheader"]'), ...(redacted ? { redacted: true } : {}) };
      });
      const target = isFooter ? footerRows : isHeader ? headerRows : bodyRows;
      target.push({ cells: values });
    }
    return { heading: businessText(textOf(table.caption)) || headingOf(table), headerRows, bodyRows, footerRows };
  }

  function orderMetadata(card) {
    const entries = [];
    function read(node) {
      if (!visible(node) || node.matches(tableSelector + ', ' + orderWrapperSelector + ', form')) return;
      if (node.querySelector(tableSelector + ', ' + orderWrapperSelector + ', form')) {
        for (const child of node.childNodes) {
          if (child.nodeType === Node.TEXT_NODE) {
            const value = businessText(child.textContent || '');
            if (value) entries.push(value);
          } else if (child.nodeType === Node.ELEMENT_NODE) {
            read(child);
          }
        }
        return;
      }
      const value = businessText(textOf(node));
      if (value) entries.push(...value.split('\n').map(line => line.trim()).filter(Boolean));
    }
    read(card);
    return entries;
  }

  const orders = [];
  const ordersByCard = new Map();
  const tables = [];
  const tableComponents = new Map();
  for (const tableElement of tableElements) {
    const table = readTable(tableElement);
    if (!table.headerRows.length && !table.bodyRows.length && !table.footerRows.length) continue;
    const card = tableElement.closest(orderWrapperSelector)?.closest('.bg-white');
    if (!card) {
      tables.push(table);
      const component = tableElement.closest('.so-table, .soui-table-container, .ant-table-container, .arco-table-content-inner');
      if (component) {
        const members = tableComponents.get(component) || [];
        members.push(table);
        tableComponents.set(component, members);
      }
      continue;
    }
    let order = ordersByCard.get(card);
    if (!order) {
      const metadataText = orderMetadata(card);
      const orderId = metadataText.join(' ').match(/订单号\s*[:：]\s*([\w-]+)/)?.[1] || null;
      const fields = metadataText.flatMap(line => {
        const match = line.match(/^([^:：]{1,36})[:：]\s*(.+)$/);
        if (!match || /\d{4}[/-]\d{1,2}[/-]\d{1,2}/.test(match[1])) return [];
        return [{ label: match[1].trim(), value: match[2].trim() }];
      });
      order = { orderId, fields, metadataText, tables: [] };
      ordersByCard.set(card, order);
      orders.push(order);
    }
    order.tables.push(table);
  }
  const mergedHeaders = new Set();
  const rowWidth = row => row?.cells.reduce((sum, cell) => sum + cell.colSpan, 0) || 0;
  for (const group of tableComponents.values()) {
    if (group.length !== 2) continue;
    const [header, body] = group;
    if (!header.headerRows.length || header.bodyRows.length || header.footerRows.length || body.headerRows.length || !body.bodyRows.length) continue;
    const headerWidth = rowWidth(header.headerRows[0]);
    if (!headerWidth || headerWidth !== rowWidth(body.bodyRows[0])) continue;
    body.heading ||= header.heading;
    body.headerRows = header.headerRows;
    const protectedColumns = new Set();
    for (const row of header.headerRows) {
      let column = 0;
      for (const cell of row.cells) {
        if (credentialLabel.test(cell.text)) {
          for (let offset = 0; offset < cell.colSpan; offset++) protectedColumns.add(column + offset);
        }
        column += cell.colSpan;
      }
    }
    for (const row of [...body.bodyRows, ...body.footerRows]) {
      let column = 0;
      for (const cell of row.cells) {
        const redacted = Array.from({ length: cell.colSpan }, (_, offset) => column + offset).some(index => protectedColumns.has(index));
        if (redacted) Object.assign(cell, { text: null, redacted: true });
        column += cell.colSpan;
      }
    }
    mergedHeaders.add(header);
  }

  const cardSelector = '.s-dashboard-item, dl, [class*="activitiesItem"]';
  const cards = elements(content, cardSelector).filter(card => !card.parentElement?.closest(cardSelector)).flatMap(card => {
    const lines = businessText(textOf(card)).split('\n').map(line => line.trim()).filter(Boolean);
    if (!lines.length) return [];
    let fields = [];
    if (card.matches('dl')) {
      fields = elements(card, 'dt').filter(label => !credentialLabel.test(textOf(label))).map(label => ({ label: businessText(textOf(label)),
        value: label.nextElementSibling?.matches('dd') ? businessText(textOf(label.nextElementSibling)) : null }));
    } else if (card.matches('.s-dashboard-item') && lines.length >= 2 && !credentialLabel.test(textOf(card).split('\n')[0].trim())) {
      fields = [{ label: lines[0], value: lines[1] }];
    }
    return [{ heading: headingOf(card), lines, fields }];
  });

  const headings = elements(content, 'h1, h2, h3, h4, h5, h6, [role="heading"], .soui-card-title').flatMap(heading => {
    if (heading.closest(tableSelector)) return [];
    const value = businessText(textOf(heading));
    return value ? [{ text: value, level: Number(heading.getAttribute('aria-level') || heading.tagName.substring(1)) || null }] : [];
  });
  const textBlocks = elements(content, 'p, [role="note"], [role="status"], figcaption, [role="img"][aria-label]').flatMap(block => {
    if (block.closest(`${tableSelector}, ${cardSelector}, form, nav, [role="dialog"], .soui-pagination`)) return [];
    const value = businessText(textOf(block) || block.getAttribute('aria-label') || '');
    return value ? [{ heading: headingOf(block), text: value }] : [];
  });

  const tabs = elements(content, '[role="tab"], .soui-tabs-tab, .ant-tabs-tab').flatMap(tab => {
    const label = businessText(textOf(tab));
    return label ? [{ label, selected: tab.matches('[aria-selected="true"], [data-state="active"], [data-soui-state="active"], .soui-tabs-tab-active, .ant-tabs-tab-active') }] : [];
  });
  const detailLinks = elements(content, 'a, button, [role="button"]').flatMap(link => {
    const label = businessText(textOf(link) || link.getAttribute('aria-label') || '');
    if (!label || !/详情|明细|^查看$|^查看记录$/.test(label) || /编辑|修改|申请|删除|提交|上传|新增/.test(label)) return [];
    return [{ label, url: cleanUrl(link.getAttribute('href')) }];
  });

  const pagers = elements(content, '.soui-pagination, .ant-pagination, [role="navigation"][aria-label="分页"]');
  const pager = pagers.at(-1);
  const paginationText = textOf(pager);
  const matchTotal = paginationText.match(/共\s*([\d,，]+)\s*(?:条|项|个)/);
  const sizePattern = /^(\d+)\s*(?:条|项|个)?\s*\/\s*页(?=$|\s)/;
  const matchSize = elements(pager, 'button, span, [role="combobox"], .soui-select-selector')
    .map(control => textOf(control).match(sizePattern)).filter(Boolean).at(-1) ||
    [...(pager?.children || [])].map(textOf).join('\n').match(/(?:^|\n)(\d+)\s*(?:条|项|个)?\s*\/\s*页(?=$|\s)/);
  const total = matchTotal ? Number(matchTotal[1].replaceAll(',', '').replaceAll('，', '')) : null;
  const pageSize = matchSize ? Number(matchSize[1]) : null;
  const activeControl = elements(pager, '[aria-current="page"], .soui-button-primary, .ant-pagination-item-active').at(-1);
  const activeText = textOf(activeControl);
  const currentPage = /^\d+$/.test(activeText) ? Number(activeText) : null;
  const nextControl = elements(pager, '[aria-label="下一页"], [title="下一页"], .soui-pagination-next, .ant-pagination-next').at(-1);
  const nextAvailable = nextControl ? !nextControl.matches('button:disabled, [aria-disabled="true"], .ant-pagination-disabled') :
    currentPage !== null && total !== null && pageSize ? currentPage * pageSize < total : null;
  const pagination = { text: paginationText, currentPage, total, pageSize, nextAvailable };
  return { title: businessText(document.title), route, headings, tables: tables.filter(table => !mergedHeaders.has(table)), cards, orders, tabs, textBlocks, detailLinks, pagination,
    ...(includeSectionText ? { sectionText: readSectionText(content) } : {}),
    state: { empty, loading, verificationRequired, pathMatches, mainVisible: Boolean(main) } };
}
