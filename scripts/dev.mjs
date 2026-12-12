import { spawn } from 'node:child_process';

const children = [
  spawn('pnpm', ['--filter', '@pharos/server', 'dev'], { stdio: 'inherit' }),
  spawn('pnpm', ['--filter', '@pharos/web', 'dev'], { stdio: 'inherit' }),
];

let exiting = false;
function shutdown(code = 0) {
  if (exiting) return;
  exiting = true;
  for (const child of children) {
    try {
      child.kill('SIGTERM');
    } catch {
      // Ignore
    }
  }
  process.exit(code);
}

for (const child of children) {
  child.on('exit', (code) => {
    if (!exiting) shutdown(code ?? 0);
  });
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
