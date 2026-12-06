const amazonDesignScopes=new Set(['main_count','main_only','main_and_6','main_6_old_aplus','main_6_premium_aplus','old_aplus_only','premium_aplus_only','thd_only','custom']);
export const isAmazonDesignScope = scope => amazonDesignScopes.has(scope);

export const INDEPENDENT_IMAGE_SCOPE = 'rongyue_independent';

export function independentImageSlots({main_count:mainCount,detail_count:detailCount}) {
  const counts = [mainCount, detailCount];
  if (counts.some(count => !Number.isInteger(count) || count < 0 || count > 10) ||
      mainCount + detailCount < 1 || mainCount + detailCount > 14) {
    throw Object.assign(new Error('每类可选 0 至 10 张，每套合计须为 1 至 14 张'), {status:400});
  }
  const types = [
    {type:'main',label:'主图',count:mainCount,ratio:'1:1'},
    {type:'detail',label:'详情图',count:detailCount,ratio:'2:3'}
  ];
  return types.flatMap(({type,label,count,ratio}) => Array.from({length:count}, (_, index) => ({
    slot: (type === 'detail' ? mainCount : 0) + index,
    imageType: type,
    imageIndex: index + 1,
    title: `【${label}${index + 1}】`,
    ratio,
    detail: type === 'main'
      ? '在方形画面中清晰展现商品，准确还原商品外形、颜色和结构。'
      : '使用纵向信息布局，围绕已确认的一个卖点、细节或用途组织画面。'
  })));
}

// Main-image-only sets may extend beyond the legacy seven gallery slots.
export const isAplusSlot = (payload, slot) => slot >= 7 && !['main_count',INDEPENDENT_IMAGE_SCOPE].includes(payload.design_scope);
export const isSharedTemuDesign = payload => payload.platform === 'temu' && payload.image_workflow === 'shared';
export const TEMU_DESIGN_REVISION = 'single-design-parity-20261115';

export function mainImageCount(payload) {
  if (!Number.isInteger(payload.image_count) || payload.image_count < 1 || payload.image_count > 10) {
    throw Object.assign(new Error('每套主图张数须为 1 至 10 的整数'), {status:400});
  }
  if (!['fast','master'].includes(payload.generation_mode) || payload.custom_layout) {
    throw Object.assign(new Error('仅生成主图请使用快速或大师模式，不混用自定义 A+ 方案'), {status:400});
  }
  return payload.image_count;
}
