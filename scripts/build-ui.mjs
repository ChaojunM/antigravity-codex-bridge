import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const cssPath = path.join(ROOT, 'ui', 'styles.css');
const entryPath = path.join(ROOT, 'ui', 'app.ts');
const distDir = path.join(ROOT, 'dist');
const outHtmlPath = path.join(distDir, 'app.html');

fs.mkdirSync(distDir, { recursive: true });

const built = await esbuild.build({
  entryPoints: [entryPath],
  bundle: true,
  format: 'iife',
  target: ['es2022'],
  minify: true,
  write: false,
  platform: 'browser',
});

const jsCode = built.outputFiles[0].text;
const cssCode = fs.readFileSync(cssPath, 'utf8');

const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Codex Bridge</title>
  <style>${cssCode}</style>
</head>
<body>
  <div id="root"></div>
  <script>${jsCode.replace(/<\/script>/gi, '<\\/script>')}</script>
</body>
</html>
`;

fs.writeFileSync(outHtmlPath, html, 'utf8');
console.log(`Built ${outHtmlPath} (${(Buffer.byteLength(html, 'utf8') / 1024).toFixed(1)} KiB)`);
