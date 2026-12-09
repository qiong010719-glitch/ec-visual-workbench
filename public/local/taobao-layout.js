/* Pure Taobao shell mapping. Output slots are allocated from the three requested counts.
   Internal titles stay 主图 / 卖点图 / SKU图 / 高级A+ so the planner and single-slot redraw keep working.
   Shortcut sizes stay the workbench trio: 1:1 → 1024², 16:9 → 1536×1024, 3:4 → 1024×1536.
   Custom width/height and style choices use the existing slot directives. */
(function (root) {
  const SIZE_CHOICES = [
    {id:'square', ratio:'1:1', label:'工作台可选尺寸 · 方图', pixels:'1024×1024'},
    {id:'landscape', ratio:'16:9', label:'工作台可选尺寸 · 横图', pixels:'1536×1024'},
    {id:'portrait', ratio:'3:4', label:'工作台可选尺寸 · 竖图', pixels:'1024×1536'}
  ];
  const SET_STYLES = [
    {id:'off', label:'不强制', note:''},
    {id:'scene', label:'场景广告', note:'整套风格：场景广告。主图、SKU图和详情都放进能看懂用途的使用场景，用同一套光色和字体讲购买理由，不要拆成互不相干的棚拍。'},
    {id:'white_studio', label:'纯白棚拍', note:'整套风格：纯白棚拍。主图、SKU图和详情都以干净浅色背景为主，产品完整、光线均匀，少放生活杂物。这是出图方向，不是实拍承诺。'},
    {id:'minimal', label:'极简留白', note:'整套风格：极简留白。主图、SKU图和详情都留出大块空白，主体少而清楚，文字短，不要堆满图标和装饰。'},
    {id:'lifestyle', label:'生活方式', note:'整套风格：生活方式。主图、SKU图和详情都放进与商品用途相符的日常空间，手部或人物动作自然，整套地点和光线互相呼应。'},
    {id:'guochao', label:'国潮质感', note:'整套风格：国潮质感。主图、SKU图和详情共用一套中式纹样、墨色和强调色的版式，产品仍是主体，不改商品结构和已确认事实。'},
    {id:'keep', label:'原有风格', note:'整套风格：原有风格。主图、SKU图和详情都贴近当前素材的配色、摆放和包装气质，不另换成场景广告、棚拍或国潮装饰。'},
    {id:'light_luxury', label:'轻奢高级', note:'整套风格：轻奢高级。主图、SKU图和详情共用克制的金属高光、深浅中性色和少量精致空白，产品仍是主体，不改商品结构和已确认事实。这是出图方向，不是实拍承诺，也不绑定某一品类。'},
    {id:'fresh_japanese', label:'清新日系', note:'整套风格：清新日系。主图、SKU图和详情用浅色、柔光和干净空白，杂物少，产品仍是主体，不改商品结构和已确认事实。这是出图方向，不是实拍承诺，也不绑定某一品类。'},
    {id:'morandi', label:'莫兰迪低饱和', note:'整套风格：莫兰迪低饱和。主图、SKU图和详情用灰调低饱和配色，对比收着，不改产品已确认的颜色事实，也不改商品结构。这是出图方向，不是实拍承诺，也不绑定某一品类。'},
    {id:'warm_mood', label:'暖色氛围', note:'整套风格：暖色氛围。主图、SKU图和详情用同一套暖色光和柔和背景，气氛统一，产品仍是主体，不改商品结构和已确认事实。这是出图方向，不是实拍承诺，也不绑定某一品类。'},
    {id:'cool_minimal', label:'冷色极简', note:'整套风格：冷色极简。主图、SKU图和详情用冷色、少装饰和大块空白，主体清楚，产品仍是主体，不改商品结构和已确认事实。这是出图方向，不是实拍承诺，也不绑定某一品类。'},
    {id:'studio_light', label:'影棚光感', note:'整套风格：影棚光感。主图、SKU图和详情用可控的主光和轮廓光，背景干净，产品完整入镜。这是光线方向，不是实拍承诺，不改商品结构和已确认事实，也不绑定某一品类。'},
    {id:'film_look', label:'胶片质感', note:'整套风格：胶片质感。主图、SKU图和详情用偏胶片的柔和色彩和轻微颗粒，整套统一，产品仍是主体，不改商品结构和已确认事实。这是出图方向，不是实拍承诺，也不绑定某一品类。'},
    {id:'sunlit', label:'通透阳光', note:'整套风格：通透阳光。主图、SKU图和详情用明亮通透的自然光，阴影轻，产品仍是主体，不改商品结构和已确认事实。这是出图方向，不是实拍承诺，也不绑定某一品类。'},
    {id:'dark_tone', label:'暗调质感', note:'整套风格：暗调质感。主图、SKU图和详情用深色背景和集中的主体光，四周收暗，产品仍看得清，不改商品结构和已确认事实。这是出图方向，不是实拍承诺，也不绑定某一品类。'},
    {id:'high_contrast', label:'高对比撞色', note:'整套风格：高对比撞色。主图、SKU图和详情用同一套高对比色块，颜色少而明确，产品仍是主体，不改商品结构和已确认事实。这是出图方向，不是实拍承诺，也不绑定某一品类。'}
  ];
  const CUSTOM_MIN = 64;
  const CUSTOM_MAX = 8192;
  const PORTRAIT_RATIOS = ['3:4', '2:3', '9:16'];
  const DEFAULTS = {
    mainCount:5, skuCount:1, detailCount:3,
    sizes:{main:'square', sku:'square', detail:'portrait'},
    customSizes:{main:null, sku:null, detail:null},
    detailWhitespace:true, background:'off', setStyle:'off', skuMode:'combined', skuSpecs:[]
  };
  function clampInt(value, min = 0) {
    const n = Number(value);
    if (!Number.isSafeInteger(n)) return min;
    return Math.max(min, n);
  }
  function clampLayout(spec) {
    let mainCount = clampInt(spec?.mainCount);
    let skuCount = clampInt(spec?.skuCount);
    let detailCount = clampInt(spec?.detailCount);
    return {mainCount, skuCount, detailCount};
  }
  function sizesOf(spec) {
    const sizes = spec?.sizes || {};
    const known = id => SIZE_CHOICES.some(choice => choice.id === id);
    return {
      main: known(sizes.main) ? sizes.main : DEFAULTS.sizes.main,
      sku: known(sizes.sku) ? sizes.sku : DEFAULTS.sizes.sku,
      detail: known(sizes.detail) ? sizes.detail : DEFAULTS.sizes.detail
    };
  }
  function parsePixel(value) {
    const text = String(value ?? '').trim();
    if (!/^\d+$/.test(text)) return null;
    const n = Number(text);
    if (n < CUSTOM_MIN || n > CUSTOM_MAX) return null;
    return n;
  }
  function parseCustomSize(value) {
    if (!value || typeof value !== 'object') return null;
    const width = parsePixel(value.width);
    const height = parsePixel(value.height);
    if (width == null || height == null) return null;
    return {width, height};
  }
  function customSizesOf(spec) {
    const raw = spec?.customSizes || {};
    return {
      main: parseCustomSize(raw.main),
      sku: parseCustomSize(raw.sku),
      detail: parseCustomSize(raw.detail)
    };
  }
  function normalize(spec) {
    const counts = clampLayout(spec || DEFAULTS);
    const backgrounds = backgroundsOf(spec);
    return {
      ...counts,
      sizes: sizesOf(spec || DEFAULTS),
      customSizes: customSizesOf(spec || DEFAULTS),
      detailWhitespace: !!(spec && Object.prototype.hasOwnProperty.call(spec, 'detailWhitespace') ? spec.detailWhitespace : DEFAULTS.detailWhitespace),
      detailPadding:Number.isSafeInteger(Number(spec?.detailPadding))&&Number(spec.detailPadding)>=0?Number(spec.detailPadding):64,
      outputFit:spec?.outputFit==='cover'?'cover':'contain',
      ...(spec?.designControls?{designControls:JSON.parse(JSON.stringify(spec.designControls))}:{}),
      countMode:['smart','range'].includes(spec?.countMode)?spec.countMode:'fixed',
      countRanges:spec?.countRanges&&typeof spec.countRanges==='object'?JSON.parse(JSON.stringify(spec.countRanges)):{main:{min:1,max:5},detail:{min:1,max:7}},
      backgrounds, background: backgrounds[0] || 'off',
      setStyle: styleOf(spec).id,
      skuMode:['photo','manual'].includes(spec?.skuMode)?spec.skuMode:'combined',
      // Reducing this batch's count hides cards; it must not erase their saved
      // photos, variant bindings or dimensions when the count is increased again.
      skuSpecs:Array.from({length:Math.max(counts.skuCount,Array.isArray(spec?.skuSpecs)?spec.skuSpecs.length:0)},(_,i)=>{
        const value=spec?.skuSpecs?.[i] || {};
        return {photoId:typeof value.photoId==='string'?value.photoId:null,name:String(value.name || '').slice(0,80),unit:['mm','cm','m'].includes(value.unit)?value.unit:'cm',
          variantId:String(value.variantId||''),
          ...Object.fromEntries(['length','width','height','depth'].map(key=>[key,String(value[key] ?? '').slice(0,20)]))};
      })
    };
  }
  function backgroundsOf(spec) {
    const selected = Array.isArray(spec?.backgrounds) ? spec.backgrounds : [spec?.background];
    return ['white','transparent'].filter(mode => selected.includes(mode));
  }
  function skuVariants(spec) {
    const selected = backgroundsOf(spec);
    return selected.length ? selected : ['off'];
  }
  function slotKey(item) {
    return item.zone === 'sku' ? `sku:${item.skuIndex || item.index}:${item.background || 'off'}` : `${item.zone}:${item.index}`;
  }
  function styleOf(spec) {
    return SET_STYLES.find(item => item.id === spec?.setStyle) || SET_STYLES[0];
  }
  function styleNote(spec) {
    return styleOf(spec).note || '';
  }
  function activeSlots(spec) {
    const c = clampLayout(spec);
    const slots = [];
    let slot = c.mainCount > 0 ? 0 : 1;
    for (let i = 0; i < c.mainCount; i++) slots.push({slot:slot++, zone:'main', index:i + 1});
    let index = 0;
    for (const background of skuVariants(spec)) for (let k = 0; k < c.skuCount; k++)
      slots.push({slot:slot++, zone:'sku', index:++index, skuIndex:k + 1, background});
    // Preserve the classic 0-6 / 7+ visual grouping when it is available,
    // then grow details after the main/SKU range instead of overlapping it.
    slot = Math.max(7, slot);
    for (let d = 0; d < c.detailCount; d++) slots.push({slot:slot++, zone:'detail', index:d + 1});
    return slots;
  }
  function zoneForSlot(slot, spec) {
    const value = Number(slot);
    if (!Number.isSafeInteger(value) || value < 0) return null;
    const c = clampLayout(spec);
    if (value < c.mainCount) return {slot:value, zone:'main', index:value + 1};
    const skuStart = c.mainCount > 0 ? c.mainCount : 1;
    const variants = skuVariants(spec), skuTotal = c.skuCount * variants.length;
    if (value >= skuStart && value < skuStart + skuTotal) return {slot:value, zone:'sku', index:value - skuStart + 1,
      skuIndex:(value - skuStart) % c.skuCount + 1, background:variants[Math.floor((value - skuStart) / c.skuCount)]};
    const detailStart = Math.max(7, skuStart + skuTotal);
    if (value >= detailStart && value < detailStart + c.detailCount) return {slot:value, zone:'detail', index:value - detailStart + 1};
    return null;
  }
  function customerLabel(slot, spec) {
    const item = zoneForSlot(slot, spec);
    if (!item) return '';
    if (item.zone === 'main') return `淘宝主图 ${item.index}`;
    if (item.zone === 'sku') return `SKU图 ${item.skuIndex}` + (backgroundsOf(spec).length > 1 ? (item.background === 'white' ? ' · 白底图' : ' · 透明图') : '');
    return `详情 ${item.index}`;
  }
  function toCustomLayout(spec, directives) {
    const c = normalize(spec);
    const main = c.mainCount > 0 ? 1 : 0;
    const sub = (c.mainCount > 0 ? c.mainCount - 1 : 0) + c.skuCount * skuVariants(c).length;
    return {
      main, sub, aplus: c.detailCount, aplusType:'premium',
      directives: directives || {},
      taobao: {...c, applied:true}
    };
  }
  function countsMatch(layout) {
    if (!layout?.taobao?.applied) return false;
    const mapped = toCustomLayout(layout.taobao, {});
    return mapped.main === (layout.main | 0) && mapped.sub === (layout.sub | 0) && mapped.aplus === (layout.aplus | 0);
  }
  function gcd(a, b) {
    let x = a, y = b;
    while (y) { const t = y; y = x % y; x = t; }
    return x || 1;
  }
  function reducedRatio(width, height) {
    const g = gcd(width, height);
    return `${width / g}:${height / g}`;
  }
  function nearestPortrait(width, height) {
    const aspect = width / height;
    let best = PORTRAIT_RATIOS[0];
    let bestDelta = Infinity;
    for (const ratio of PORTRAIT_RATIOS) {
      const [w, h] = ratio.split(':').map(Number);
      const delta = Math.abs(w / h - aspect);
      if (delta < bestDelta) { bestDelta = delta; best = ratio; }
    }
    return best;
  }
  function aspectRatioForPixels(width, height) {
    const reduced = reducedRatio(width, height);
    if (reduced === '1:1' || reduced === '16:9' || PORTRAIT_RATIOS.includes(reduced)) return reduced;
    if (height > width) return nearestPortrait(width, height);
    if (width === height) return '1:1';
    return reduced;
  }
  function ratioForZone(zone, spec) {
    const normalized = normalize(spec);
    const custom = normalized.customSizes[zone];
    if (custom) return aspectRatioForPixels(custom.width, custom.height);
    const id = normalized.sizes[zone] || (zone === 'detail' ? 'portrait' : 'square');
    return SIZE_CHOICES.find(choice => choice.id === id)?.ratio || '1:1';
  }
  function slotFromTitle(title, spec) {
    const text = String(title || '');
    const c = clampLayout(spec || DEFAULTS);
    const skuStart = c.mainCount > 0 ? c.mainCount : 1;
    const skuTotal = c.skuCount * skuVariants(spec).length;
    const detailStart = Math.max(7, skuStart + skuTotal);
    const skuMatch = text.match(/SKU图\s*(\d+)/);
    if (skuMatch) {
      const index = Number(skuMatch[1]);
      return Number.isSafeInteger(index) && index >= 1 && index <= skuTotal ? skuStart + index - 1 : null;
    }
    const detailMatch = text.match(/(?:A\s*\+\s*模块|详情\s*)(\d+)/);
    if (detailMatch) {
      const index = Number(detailMatch[1]);
      return Number.isSafeInteger(index) && index >= 1 && index <= c.detailCount ? detailStart + index - 1 : null;
    }
    if (/卖点图/.test(text)) {
      const match = text.match(/卖点图\s*(\d+)/);
      return match ? Number(match[1]) : null;
    }
    if (/A\s*\+\s*模块/.test(text)) {
      const match = text.match(/模块\s*(\d+)/);
      return match ? 6 + Number(match[1]) : null;
    }
    if (text.includes('主图') && !text.includes('THD')) return 0;
    return null;
  }
  function ratioForTitle(title, spec) {
    const slot = slotFromTitle(title, spec);
    const item = slot == null ? null : zoneForSlot(slot, spec);
    if (!item) return null;
    return ratioForZone(item.zone, spec);
  }
  function backgroundNote(mode) {
    if (mode === 'transparent') return '本张必须输出具有真实 alpha 通道的透明 PNG，背景区域透明，不用白色或棋盘格冒充透明，不添加场景或铺满的阴影。系统检查返回文件的透明像素，不合格结果不能标为透明图。';
    if (mode === 'white') return '本张为白底图：不透明纯白背景（#FFFFFF），禁止透明或半透明背景；产品完整入镜，不要场景、不要阴影铺满，也不要营销文字，保留SKU规格文字。';
    return '';
  }
  function directiveNote(zone, spec, background) {
    const c = normalize(spec);
    if (zone === 'detail' && c.detailWhitespace) return '详情图底部留出一条干净留白，用来和下一卖点分开；主体和文字不要贴底。';
    if (zone === 'sku') return backgroundNote(background || c.background);
    return '';
  }
  function sizeNote(zone, spec) {
    if (zone !== 'main' && zone !== 'sku' && zone !== 'detail') return '';
    const custom = normalize(spec).customSizes[zone];
    if (!custom) return '';
    const ratio = aspectRatioForPixels(custom.width, custom.height);
    return `本张自定义宽高：宽 ${custom.width} 像素，高 ${custom.height} 像素，画幅 ${ratio}。按这个宽高安排构图，产品完整留在画面里。`;
  }
  function skuReferenceNote(filename) {
    return `本张 SKU 图以已上传的规格图「${filename}」为参考。完整展示这一款商品，保留清晰可辨的尺寸、单位、颜色和款式；清理截图界面，不做卖点拼版。不要只按产品主体图来画，也不要换成其他规格。`;
  }
  function attachSkuRefs(directives, spec, photos) {
    if(normalize(spec).skuMode==='combined'){
      const normalized=normalize(spec);let attached=false;
      const next=(directives||[]).map(item=>{
        const slot=zoneForSlot(item.slot,spec);if(slot?.zone!=='sku')return item;
        const id=normalized.skuSpecs[slot.skuIndex-1].photoId;
        const photo=(photos||[]).find(p=>p.id===id);
        if(photo)attached=true;
        // IDs survive removal/renumbering of another material. Never repeat another SKU's photo.
        return {...item,ref_images:photo?[photo.filename]:[],sku_input:{...item.sku_input,photo_missing:!!id&&!photo}};
      });
      return {directives:next,attached};
    }
    if(spec?.skuMode==='manual')return {directives:(directives || []).map(item=>zoneForSlot(item.slot,spec)?.zone==='sku'?{...item,ref_images:[]}:item),attached:false};
    const names = [];
    for (const photo of photos || []) {
      const name = (typeof photo === 'string' ? photo : photo?.filename || '').trim();
      if (name && !names.includes(name)) names.push(name);
    }
    const source = directives || [];
    if (!names.length) return {directives: source, attached: false};
    const skuSlots = activeSlots(spec).filter(item => item.zone === 'sku');
    if (!skuSlots.length) return {directives: source, attached: false};
    const bySlot = new Map(skuSlots.map(item => [item.slot, names[Math.min(item.skuIndex - 1, names.length - 1)]]));
    const next = source.map(item => {
      const filename = bySlot.get(item.slot);
      if (!filename) return item;
      return {...item, taobao_role:'sku', ref_images: [filename], requirement: [item.requirement, skuReferenceNote(filename)].filter(Boolean).join('；')};
    });
    return {directives: next, attached: true};
  }
  function annotateDirectives(dirs, spec, oneShot) {
    let used = false;
    const style = styleNote(spec);
    const directives = (dirs || []).map(item => {
      const mapped = zoneForSlot(item.slot, spec), zone = mapped?.zone;
      const notes = [];
      const zoneNote = directiveNote(zone, spec, mapped?.background);
      if (zoneNote) notes.push(zoneNote);
      if (oneShot && oneShot.slot === item.slot && oneShot.note) { notes.push(oneShot.note); used = true; }
      if (zone && style) notes.push(zone==='sku' && mapped.background!=='off'
        ? `整套风格：${styleOf(spec).label}。本张只协调商品光线和字体，${mapped.background==='white'?'白底':'透明背景'}要求优先，不添加生活场景或人物。`
        : style);
      const size = sizeNote(zone, spec);
      if (size) notes.push(size);
      if (!zone && !notes.length) return item;
      const next = {...item};
      if (zone) {
        next.taobao_role = zone;
        next.taobao_style = styleOf(spec).id;
        if(zone==='sku'){
          const normalized=normalize(spec),index=mapped.skuIndex-1;
          const {photoId,...fields}=normalized.skuSpecs[index];
          next.sku_input={version:normalized.skuMode==='combined'?2:1,mode:normalized.skuMode,...(normalized.skuMode!=='photo'?fields:{})};
          next.sku_background=mapped.background;
        }else delete next.sku_input;
        next.aspect_ratio = ratioForZone(zone, spec);
        if (item.title) next.title = zone === 'main' ? (mapped.index === 1 ? '【主图】' : `【卖点图${mapped.index - 1}】`)
          : zone === 'sku' ? `【SKU图${mapped.index}】` : `【高级A+模块${mapped.index}】`;
      }
      if (notes.length) next.requirement = [item.requirement, ...notes].filter(Boolean).join('；');
      const custom = zone === 'main' || zone === 'sku' || zone === 'detail' ? customSizesOf(spec)[zone] : null;
      if (custom) next.custom_size = {width: custom.width, height: custom.height};
      if(zone){
        const c=normalize(spec);
        next.output_spec={...(custom||{}),fit:c.outputFit,paddingBottom:zone==='detail'&&c.detailWhitespace?c.detailPadding:0,
          background:zone==='sku'&&['white','transparent'].includes(mapped.background)?mapped.background:'original'};
      }
      return next;
    });
    return {directives, used};
  }
  function backgroundSlot(spec, mode) {
    const slots = activeSlots(spec);
    if (mode) return slots.find(item => item.zone === 'sku' && item.background === mode)?.slot ?? null;
    return (slots.find(item => item.zone === 'sku') || slots.find(item => item.zone === 'main') || slots.find(item => item.zone === 'detail'))?.slot ?? null;
  }
  root.TaobaoLayout = {
    SIZE_CHOICES, SET_STYLES, CUSTOM_MIN, CUSTOM_MAX, DEFAULTS, clampLayout, normalize, backgroundsOf, skuVariants, slotKey, activeSlots, zoneForSlot, customerLabel,
    toCustomLayout, countsMatch, ratioForZone, aspectRatioForPixels, parseCustomSize,
    slotFromTitle, ratioForTitle, backgroundNote,
    directiveNote, sizeNote, styleOf, styleNote, annotateDirectives, attachSkuRefs, skuReferenceNote, backgroundSlot
  };
})(typeof window !== 'undefined' ? window : globalThis);
