import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const distDir = path.join(ROOT, 'dist');
const outPath = path.join(distDir, 'server.mjs');

fs.mkdirSync(distDir, { recursive: true });

await esbuild.build({
  entryPoints: [path.join(ROOT, 'server', 'index.mjs')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: ['node22'],
  minify: true,
  outfile: outPath,
  banner: {
    js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
  },
});

console.log(`Built ${outPath} (${(fs.statSync(outPath).size / 1024).toFixed(1)} KiB)`);
