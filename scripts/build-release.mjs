import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const outDir = process.argv[2] || 'D:\\codex-bridge-installer';
const pluginOutDir = path.join(outDir, 'plugin');
const distOutDir = path.join(pluginOutDir, 'dist');

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(distOutDir, { recursive: true });
fs.mkdirSync(path.join(pluginOutDir, 'assets'), { recursive: true });
fs.mkdirSync(path.join(pluginOutDir, 'skills', 'codex-bridge'), { recursive: true });

// 1. Bundle UI into single self-contained HTML
const uiBuild = await esbuild.build({
  entryPoints: [path.join(ROOT, 'ui', 'app.ts')],
  bundle: true,
  format: 'iife',
  target: ['es2022'],
  minify: true,
  write: false,
  platform: 'browser',
});

const cssCode = fs.readFileSync(path.join(ROOT, 'ui', 'styles.css'), 'utf8');
const appHtml = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Codex Bridge</title>
  <style>${cssCode}</style>
</head>
<body>
  <div id="root"></div>
  <script>${uiBuild.outputFiles[0].text.replace(/<\/script>/gi, '<\\/script>')}</script>
</body>
</html>
`;
fs.writeFileSync(path.join(distOutDir, 'app.html'), appHtml, 'utf8');

// 2. Bundle MCP Server into single zero-dependency ESM file
await esbuild.build({
  entryPoints: [path.join(ROOT, 'server', 'index.mjs')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: ['node22'],
  minify: true,
  outfile: path.join(distOutDir, 'server.mjs'),
  banner: {
    js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
  },
});

// 3. Write clean release plugin manifests & assets (no node_modules, no personal data)
const pluginJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'plugin.json'), 'utf8'));
pluginJson.version = '1.2.0';
fs.writeFileSync(path.join(pluginOutDir, 'plugin.json'), JSON.stringify(pluginJson, null, 2) + '\n', 'utf8');

const releaseMcpConfig = {
  mcpServers: {
    codex_bridge: {
      command: 'node',
      args: [
        '${PLUGIN_ROOT}/dist/server.mjs',
        '--data-dir=${PLUGIN_DATA}',
        '--ws-url=ws://127.0.0.1:4500',
      ],
    },
  },
};
fs.writeFileSync(path.join(pluginOutDir, 'mcp_config.json'), JSON.stringify(releaseMcpConfig, null, 2) + '\n', 'utf8');

fs.copyFileSync(path.join(ROOT, 'assets', 'logo.svg'), path.join(pluginOutDir, 'assets', 'logo.svg'));
fs.copyFileSync(
  path.join(ROOT, 'skills', 'codex-bridge', 'SKILL.md'),
  path.join(pluginOutDir, 'skills', 'codex-bridge', 'SKILL.md')
);
fs.copyFileSync(path.join(ROOT, 'README.md'), path.join(pluginOutDir, 'README.md'));

const serverSize = (fs.statSync(path.join(distOutDir, 'server.mjs')).size / 1024).toFixed(1);
const uiSize = (fs.statSync(path.join(distOutDir, 'app.html')).size / 1024).toFixed(1);
console.log(`Built release plugin in ${pluginOutDir}`);
console.log(`  dist/server.mjs: ${serverSize} KiB`);
console.log(`  dist/app.html:   ${uiSize} KiB`);
