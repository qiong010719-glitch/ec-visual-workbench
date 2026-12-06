import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import electron from 'electron';

const root = fileURLToPath(new URL('../', import.meta.url));
const child = spawn(electron, [root], {cwd: root, stdio: 'inherit'});
child.on('error', error => {
  console.error(error.message);
  process.exitCode = 1;
});
child.on('exit', (code, signal) => {
  process.exitCode = code ?? (signal ? 1 : 0);
});
