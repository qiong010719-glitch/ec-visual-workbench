import path from 'node:path';

// Installations start without credentials; only this user's encrypted settings supply keys.
export function desktopConfiguration(resources, dataDirectory) {
  return {
    SUANZHOU_IMAGE_BASE_URL:'https://api.suanzhou.vip/v1',SUANZHOU_IMAGE_MODEL:'gpt-image-2',
    PLANNER_BASE_URL:'https://api.suanzhou.vip/v1',PLANNER_MODEL:'gpt-6.1-sol',VISION_MODEL:'gpt-5.4-mini',
    TAOBAO_ANALYSIS_MODEL:'gpt-6.1-sol',
    VIDEO_BASE_URL:'https://api.suanzhou.vip/v1',VIDEO_MODEL:'mm-H3-768p',
    APIFY_TOKEN_FILE:path.join(dataDirectory,'settings','unused-environment-file'),
    FFMPEG_PATH:path.join(resources,'runtime','ffmpeg','ffmpeg.exe'),
    FFPROBE_PATH:path.join(resources,'runtime','ffmpeg','ffprobe.exe'),
    VIDEO_TTS_PYTHON:path.join(resources,'runtime','python','python.exe'),VIDEO_FONT_FAMILY:'Microsoft YaHei',
  };
}
export function isWorkbenchUrl(value) {
  try {const u=new URL(value);return u.protocol==='workbench:'&&u.hostname==='app'&&!u.port&&!u.username&&!u.password;}catch{return false;}
}
export function isExternalUrl(value) {
  try {const u=new URL(value);return u.protocol==='https:'&&!u.username&&!u.password;}catch{return false;}
}
