import { spawn } from 'node:child_process';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const electronBin = path.join(root, 'node_modules', '.bin', 'electron.cmd');

const child = spawn(electronBin, ['.'], {
  cwd: root,
  stdio: 'inherit',
  shell: true,
  env: {
    ...process.env,
    SELFT_DEV: '1',
    VITE_DEV_SERVER_URL: 'http://localhost:5178',
  },
});

child.on('exit', (code) => process.exit(code ?? 0));
