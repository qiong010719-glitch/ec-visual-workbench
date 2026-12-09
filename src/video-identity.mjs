import fs from 'node:fs';
import crypto from 'node:crypto';
import {hydrateModelIdentity,modelDirection} from './taobao-model.mjs';
import {mediaPath} from './video-provider.mjs';

const fail=(message,status=409)=>{throw Object.assign(new Error(message),{status});};
export const mediaHash=(url,directory)=>crypto.createHash('sha256').update(fs.readFileSync(mediaPath(url,directory,'png|jpg|webp'))).digest('hex');
export const productKey=brief=>crypto.createHash('sha256').update(JSON.stringify([brief.productName,brief.description,brief.references])).digest('hex');
export function bindVideoIdentity(brief,input,directory,tasks){
  const sceneUrl=input.startingImage||input.sceneIdentity?.reference;
  if(sceneUrl)brief={...brief,sceneIdentity:{reference:sceneUrl,sha256:mediaHash(sceneUrl,directory),description:String(input.sceneIdentity?.description||'').slice(0,1200)}};
  if(input.modelIdentity===undefined)return brief; // Existing projects retain their original contract.
  const modelIdentity=hydrateModelIdentity(input.modelIdentity,directory,{tasks})||{version:1,enabled:false};
  const referenceHashes=Object.fromEntries(brief.references.map(url=>[url,mediaHash(url,directory)]));
  return {...brief,modelIdentity,referenceHashes,identityVersion:1};
}
export function assertVideoIdentity(brief,directory,tasks){
  if(brief.sceneIdentity&&mediaHash(brief.sceneIdentity.reference,directory)!==brief.sceneIdentity.sha256)fail('主图场景参考已改变，请重新选择场景；没有提交生成。');
  if(!brief.identityVersion)return;
  hydrateModelIdentity(brief.modelIdentity,directory,{tasks});
  for(const [url,hash] of Object.entries(brief.referenceHashes))if(mediaHash(url,directory)!==hash)fail('商品参考图已改变，请新建视频版本；没有提交生成。');
}
export function videoPersonDirection(brief,shot){
  if(!brief.modelIdentity)return '';
  return modelDirection({model_identity:brief.modelIdentity},{storyboard:{humanPresence:shot.humanPresence||'none'}});
}
export function frameReferences(brief,shot){
  const refs=[brief.references[shot.referenceIndex],...brief.references.filter((_,i)=>i!==shot.referenceIndex)];
  if(brief.sceneIdentity?.reference)refs.push(brief.sceneIdentity.reference);
  if(brief.modelIdentity?.enabled&&shot.humanPresence!=='none')refs.push(...brief.modelIdentity.references.map(r=>r.url));
  return [...new Set(refs)];
}
export function assertFrame(project,shot,signature,directory,{requireReview=true}={}){
  if(!project.brief.identityVersion)return;
  const frame=project.shots[shot.id].frame;
  if(!frame||frame.signature!==signature)fail(`镜头 ${shot.id}：请先点击「一键生成分镜」补齐当前画面，无需重新上传商品或模特。`);
  if(requireReview&&frame.review!=='accepted')fail(`镜头 ${shot.id}：请查看当前分镜，点击「一键生成视频」即可整组确认。`);
  if(frame.sha256!==mediaHash(frame.url,directory))fail(`镜头 ${shot.id}：分镜图已改变，请重新确认；没有提交生成。`);
}
export function checkImportedFrame(project,shot,url,tasks){
  const task=Object.values(tasks||{}).find(t=>t.status==='completed'&&t.imageUrl===url);
  if(task?.modelIdentity&&JSON.stringify([task.modelIdentity.enabled,task.modelIdentity.id,task.modelIdentity.kind||'person',task.modelIdentity.references?.map(r=>r.sha256)])!==JSON.stringify([project.brief.modelIdentity?.enabled,project.brief.modelIdentity?.id,project.brief.modelIdentity?.kind||'person',project.brief.modelIdentity?.references?.map(r=>r.sha256)]))fail('这张图片使用的模特与本视频不同，请选择同一人物或动物的图片。');
  if(task?.modelPresence&&task.modelPresence!==shot.humanPresence)fail('这张图片的出镜安排与本镜不一致，请修改分镜或另选图片。');
  return task?{sourceImageTaskId:task.taskId||task.id,provenance:'image-task'}:{provenance:'manual-review'};
}
