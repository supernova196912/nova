import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, transform } from 'esbuild';
import CleanCSS from 'clean-css';
import { minify } from 'html-minifier-terser';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.join(root, 'web');
const output = path.join(root, 'dist');
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
async function copyStatic(from, to) {
  for (const entry of await readdir(from, { withFileTypes: true })) {
    if (entry.name === '.env' || entry.name.endsWith('.jks') || entry.name === 'build' || entry.name === '.gradle') continue;
    // Cloudflare Pages rechaza archivos > 25 MiB y el APK dentro de assets se
    // empaquetaba a sí mismo (APK de 33 MB). El APK se sirve vía /_redirects.
    if (entry.name.toLowerCase().endsWith('.apk')) continue;
    const src = path.join(from, entry.name), dest = path.join(to, entry.name);
    if (entry.isDirectory()) { await mkdir(dest, { recursive: true }); await copyStatic(src, dest); }
    else if (!['index.html', 'app.js', 'app.css', 'cinenova-mobile-tv.css'].includes(entry.name)) await cp(src, dest);
  }
}
await copyStatic(source, output);
// app-config.json está en .gitignore: en un build limpio de Pages no existe en web/.
// Garantizarlo en dist/ con la URL pública de producción.
let appConfig = { apiBaseUrl: 'https://novapelis.com', videoGatewayUrl: 'https://vg-core.novapelis.workers.dev' };
try { appConfig = { ...appConfig, ...JSON.parse(await readFile(path.join(source, 'app-config.json'), 'utf8')) }; } catch (e) {}
if (!appConfig.apiBaseUrl) appConfig.apiBaseUrl = 'https://novapelis.com';
await writeFile(path.join(output, 'app-config.json'), JSON.stringify(appConfig));
// WebView antiguos de decos/Android TV (Chromium 51-79) no entienden `?.` ni `??`.
// Compilamos a ES2015 todas las piezas JS, no solo app.js.
const JS_TARGET = 'es2015';
const bundled = await build({ entryPoints: [path.join(source, 'app.js')], outfile: path.join(output, 'app.js'), bundle: true, write: false, format: 'iife', target: JS_TARGET, minify: true, legalComments: 'none', sourcemap: false });
await writeFile(path.join(output, 'app.js'), bundled.outputFiles[0].text);
for (const file of ['catalog-data.js', 'components.js', 'genres.js', 'networks.js', 'sw.js']) {
  const src = await readFile(path.join(source, file), 'utf8');
  const result = await transform(src, { loader: 'js', target: JS_TARGET, minify: false, legalComments: 'none' });
  await writeFile(path.join(output, file), result.code);
}
for (const file of ['app.css', 'cinenova-mobile-tv.css']) {
  const result = new CleanCSS({ level: 2 }).minify(await readFile(path.join(source, file), 'utf8'));
  if (result.errors.length) throw new Error(`${file}: ${result.errors.join('; ')}`);
  await writeFile(path.join(output, file), result.styles);
}
const html = await minify(await readFile(path.join(source, 'index.html'), 'utf8'), { collapseWhitespace: true, removeComments: true, minifyCSS: true, minifyJS: false, removeRedundantAttributes: true, removeEmptyAttributes: true });
await writeFile(path.join(output, 'index.html'), html);
console.log('Web production build written to dist/ (no source maps).');
