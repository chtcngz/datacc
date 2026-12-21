import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const webRoot = path.resolve(__dirname, '..');
const srcDist = path.join(webRoot, 'dist');
const targetDist = path.resolve(webRoot, '..', 'internal', 'api', 'dist');

if (!fs.existsSync(srcDist)) {
  console.error(`sync-dist: source directory not found: ${srcDist}`);
  process.exit(1);
}

function copyDirRecursive(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

fs.rmSync(targetDist, { recursive: true, force: true });
copyDirRecursive(srcDist, targetDist);

console.log(`sync-dist: copied ${srcDist} -> ${targetDist}`);
