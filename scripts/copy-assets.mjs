import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const srcHook = path.join(root, 'src', 'main', 'hooks', 'radar-forwarder.mjs');
const dstDir = path.join(root, 'dist-electron', 'main', 'hooks');
const dstHook = path.join(dstDir, 'radar-forwarder.mjs');

if (fs.existsSync(srcHook)) {
  fs.mkdirSync(dstDir, { recursive: true });
  fs.copyFileSync(srcHook, dstHook);
}
