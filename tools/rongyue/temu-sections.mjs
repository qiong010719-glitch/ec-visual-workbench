// 仅保留看板字段，禁读申报人、证件、地址及联系方式。
export const complianceSections = [
  ['商品资质','资质上传状态','资质名称','合规要求与售卖影响'],
  ['商品实拍图','识别状态','合规要求类型','影响市场'],
  ['商品合规信息','商品合规信息','售卖影响'],
  ['负责人信息申报','申报状态'],
  ['制造商信息申报','申报状态'],
  ['违规处理','违规状态','违规对象类型','违规对象ID','违规类型','申诉状态','违规处理结果'],
  ['经营状况','措施状态','措施结果','措施对象类型','措施成因说明','请求状态'],
];

export function readNotices() {
  const entries = new Map();
  for (const node of document.querySelectorAll('[class*="new-bell_messageItem"]')) {
    const title = node.querySelector('[class*="new-bell_messageTitle"]')?.innerText.trim();
    const footer = node.querySelector('[class*="new-bell_messageFooter"]');
    const publishedDate = footer?.innerText.match(/\d{4}年\d{1,2}月\d{1,2}日/)?.[0];
    const content = footer?.previousElementSibling?.innerText.trim();
    if (title && publishedDate && content && title!==content) {
      entries.set(JSON.stringify([title,publishedDate,content]),{kind:'temu_notice',title,publishedDate,content});
    }
  }
  return [...entries.values()];
}

export function readSection({title,fields}) {
  const root = fields ? document.body : document.querySelector('.bg-shell-theme-contentContainer');
  if (!root) return null;
  const text=root.innerText;
  if(fields && ![...document.querySelectorAll('.rocket-menu-item')].some(el=>
    el.innerText.trim()===title && (/selected|active/i.test(el.className)||el.getAttribute('aria-current')==='page'))) return null;
  if (/该区暂无权限|无访问权限|需要身份验证/.test(text)) return {blocked:true};
  if (/加载中/.test(text)) return null;
  const records=[];
  const visible=e=>e.getClientRects().length;
  const tables=[...root.querySelectorAll('table')].filter(visible);
  const totalText=text.match(/共(?:有)?\s*([\d,]+)\s*条/)?.[1];
  const total=totalText===undefined ? undefined : Number(totalText.replaceAll(',',''));
  let headers=[], recognized=false;
  for (const table of tables) {
    const th=table.querySelector('thead tr');
    if(th) headers=[...th.cells].map(c=>c.innerText.trim());
    if(!headers.length) continue;
    const has = h=>headers.includes(h);
    const matches=fields ? fields.every(has) :
      title==='营销活动列表' ? has('活动主题') && has('活动时间') :
      title==='营销报名记录' ? has('商品信息') && has('报名时间') && has('活动状态') :
      title==='上新生命周期' && has('商品信息') && has('待办') && has('时间');
    if(!matches) continue;
    recognized=true;
    const spans=new Map();
    for(const row of table.querySelectorAll('tbody tr')) {
      if(!visible(row)) continue;
      const values=[];
      let index=0;
      for(let column=0;column<headers.length;column++) {
        const prev=spans.get(column);
        if(prev?.left) { values.push(prev.value); prev.left--; continue; }
        const cell=row.cells[index++];
        if(!cell || cell.colSpan!==1) break;
        const value=cell.innerText.trim();
        values.push(value);
        if(cell.rowSpan>1) spans.set(column,{value,left:cell.rowSpan-1});
      }
      if(values.length!==headers.length||index!==row.cells.length) continue;
      const get=name=>values[headers.indexOf(name)] || null;
      if(fields) {
        if(get(fields[0])) records.push({kind:'temu_compliance',category:title,
          ...Object.fromEntries(fields.map(h=>[h,get(h)]))});
      } else if(title==='营销活动列表') {
        if(get('活动主题')) records.push({kind:'temu_activity',activityName:get('活动主题'),period:get('活动时间'),
          priceRule:get('申报价格条件'),stockRule:get('库存条件'),enrolled:get('已报名')});
      } else {
        const productId=get('商品信息')?.match(/SPU\s*(?:ID)?\s*[:：]?\s*(\d+)/i)?.[1];
        if(!productId) continue;
        if(title==='营销报名记录') records.push({kind:'temu_registration',productId,
          skc:get('SKC信息')?.split('\n')[0],registeredAt:get('报名时间'),activity:get('活动类型'),
          sessions:get('报名场次'),status:get('活动状态'),priceText:get('活动申报价/折扣率')});
        else records.push({kind:'temu_lifecycle',productId,todo:get('待办'),review:get('审版信息'),
          siteStatus:get('站点信息'),timeText:get('时间')});
      }
    }
  }
  if(records.length) return {records,total};
  if(recognized && /暂无数据|暂无相关数据/.test(text) && (total==null || total===0)) return {records:[],total};
  return null;
}

export async function section(page,title,fields) {
  const handle=await page.waitForFunction(readSection,{title,fields},{timeout:16000,polling:400});
  try { return await handle.jsonValue(); } finally { await handle.dispose(); }
}
