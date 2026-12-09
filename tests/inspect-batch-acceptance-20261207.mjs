import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import {root} from '../src/server.mjs';
const folder=path.join(root,'tests/results/final-acceptance-20261207/batch');
const payload=JSON.parse(fs.readFileSync(path.join(folder,'payload.json')));
const state=JSON.parse(fs.readFileSync(path.join(folder,'data/workbench.json')));
const items=payload.slot_directives.map(d=>({...state.tasks['hyrule_tasks/qa_20261207_batch38_'+d.slot],role:d.taobao_role})).filter(t=>t.status==='completed');
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
for(const role of ['main','sku','detail']){
  const group=items.filter(t=>t.role===role),columns=role==='sku'?3:4,cellWidth=360,cellHeight=role==='detail'?470:400;
  if(!group.length)continue;
  const layers=[];
  for(let i=0;i<group.length;i++){
    const t=group[i],left=i%columns*cellWidth,top=Math.floor(i/columns)*cellHeight;
    const label=Buffer.from(`<svg width="360" height="40"><rect width="360" height="40" fill="#182338"/><text x="12" y="26" font-family="Arial" font-size="19" fill="white">${esc(role)} ${i+1} / slot ${t.slot}</text></svg>`);
    layers.push({input:label,left,top});
    layers.push({input:await sharp(path.join(folder,'data/media',path.basename(t.imageUrl))).resize(cellWidth,cellHeight-40,{fit:'contain',background:'#eeeeee'}).png().toBuffer(),left,top:top+40});
  }
  await sharp({create:{width:columns*cellWidth,height:Math.ceil(group.length/columns)*cellHeight,channels:3,background:'#ffffff'}}).composite(layers).png().toFile(path.join(folder,role+'-contact.png'));
}
fs.writeFileSync(path.join(folder,'gallery.html'),`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>38张真实批量验收</title><style>body{font-family:system-ui;background:#102037;color:#fff;margin:30px}main{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:22px}article{background:#20354e;padding:12px;border-radius:12px}img{width:100%;height:380px;object-fit:contain}a{color:#80ddff}small{display:block}</style><h1>38张真实批量验收</h1><p>主图12 · SKU9 · 详情17。SKU使用现有3款商品资料，每款3张，未虚构新的商品款式。</p><main>${items.map(t=>`<article><h2>${esc(t.role)} · 槽位 ${t.slot}</h2><a href="data/media/${path.basename(t.imageUrl)}"><img src="data/media/${path.basename(t.imageUrl)}"></a><small>${esc(t.taskId)}</small><a href="data/media/${path.basename(t.rawImageUrl||t.imageUrl)}">查看模型原始底图</a></article>`).join('')}</main></html>`);
console.log(JSON.stringify({completed:items.length,roles:Object.fromEntries(['main','sku','detail'].map(role=>[role,items.filter(t=>t.role===role).length])),folder}));
