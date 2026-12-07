import fs from 'node:fs';
import path from 'node:path';

export class Store {
  constructor(directory) {
    this.directory = directory;
    fs.mkdirSync(directory, {recursive: true});
    this.file = path.join(directory, 'workbench.json');
    this.state = fs.existsSync(this.file) ? JSON.parse(fs.readFileSync(this.file, 'utf8')) : {
      version: 1, tasks: {}
    };
    // 保留已取得的图片地址。可能抵达服务商的请求需要人工核对。
    for (const [key, task] of Object.entries(this.state.tasks)) {
      const planning = key.startsWith('agent_tasks/');
      // 旧版可能将带完整段落的失败响应保存为已完成。
      if (planning && task.status === 'completed' && ['error','failed'].includes(task.plan?.diagnostics?.finishReason)) {
        task.status = 'failed';
        task.phase = 'planning_failed';
        task.errorCode = 'PLANNER_REJECTED';
        task.error = '构思服务曾报告失败，请重新构思。';
      }
      if (['pending', 'running'].includes(task.status)) {
        task.status = 'failed';
        task.generationUnconfirmed = !task.resultUrl && Boolean(task.submissionStarted);
        task.phase = task.resultUrl ? 'download_failed' : planning ? 'planning_failed' : 'generation_failed';
        task.error = task.resultUrl ? '服务重启，已保留生成结果，可只重试下载。' :
          task.generationUnconfirmed ? '服务重启，请先核对服务商结果，再决定是否重新提交。' : '服务重启，排队任务未提交，可手动重试。';
      }
    }
    this.save();
  }
  save() {
    const temporary = this.file + '.tmp';
    fs.writeFileSync(temporary, JSON.stringify(this.state, null, 2));
    fs.renameSync(temporary, this.file);
  }
  task(key, patch) {
    this.state.tasks[key] = {...this.state.tasks[key], ...patch, updatedAt: new Date().toISOString()};
    this.save();
    return this.state.tasks[key];
  }
}
