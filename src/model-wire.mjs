// Keep the planner's validation identical for both supported text transports.
export function textEndpoint(configuration) {
  return configuration.PLANNER_BASE_URL.replace(/\/$/,'')+(configuration.PLANNER_API_FORMAT==='responses'?'/responses':'/chat/completions');
}
export function textBody(chat,configuration) {
  if(configuration.PLANNER_API_FORMAT!=='responses')return JSON.stringify(chat);
  return JSON.stringify({model:chat.model,stream:false,
    instructions:chat.messages.filter(m=>m.role==='system').map(m=>m.content).join('\n\n'),
    input:chat.messages.filter(m=>m.role!=='system'),
    ...(chat.reasoning_effort?{reasoning:{effort:chat.reasoning_effort}}:{})});
}

const responseFinishReasons = new Map([
  ['completed', 'stop'],
  ['incomplete', 'length'],
  ['failed', 'error'],
  ['cancelled', 'error']
]);

export function textResult(value,configuration) {
  if(configuration.PLANNER_API_FORMAT!=='responses')return value;
  // 兼容省略状态字段的旧服务。已给出的状态必须有明确的完成语义。
  const status = value.status === undefined ? 'completed' : value.status;
  const finishReason = value.error ? 'error' : responseFinishReasons.get(status) || 'unknown';
  const content = finishReason === 'stop' || finishReason === 'length'
    ? value.output_text || value.output?.flatMap(item => item.content || []).filter(item => item.type === 'output_text').map(item => item.text).join('') || ''
    : '';
  return {...value,choices:[{message:{content},finish_reason:finishReason}],usage:{...value.usage,prompt_tokens:value.usage?.input_tokens,completion_tokens:value.usage?.output_tokens}};
}
