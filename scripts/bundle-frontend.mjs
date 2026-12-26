import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const web = fileURLToPath(new URL('../web/', import.meta.url));
if (process.argv.length !== 3) throw new Error('usage: bundle-frontend.mjs OUTPUT_DIRECTORY');
const output = resolve(process.argv[2]);
const config = JSON.parse(process.env.TAURI_CONFIG ?? '{}');
if (config.build?.frontendDist !== undefined || config.build?.['frontend-dist'] !== undefined) {
  // A caller-specified Tauri frontend still takes precedence.
  console.log(JSON.stringify(config));
  process.exit(0);
}

const html = await readFile(join(web, 'index.html'), 'utf8');
const styleTag = /<link rel="stylesheet" href="([a-z0-9-]+[.]css)">/g;
const styles = [...html.matchAll(styleTag)];
if (!styles.length || html.match(/<link\b[^>]*rel="stylesheet"/gi)?.length !== styles.length) {
  throw new Error('expected only local stylesheets in web/index.html');
}
const firstStyle = styles[0].index;
const afterStyles = styles.at(-1).index + styles.at(-1)[0].length;
const moduleTag = /<script type="module" src="([a-z0-9-]+[.]js)"><\/script>/g;
const modules = [...html.matchAll(moduleTag)];
if (!modules.length || html.match(/<script\b/gi)?.length !== modules.length) {
  throw new Error('expected only local ES module script tags in web/index.html');
}
const start = modules[0].index;
const end = modules.at(-1).index + modules.at(-1)[0].length;
if (afterStyles > start || html.slice(firstStyle, afterStyles).replace(styleTag, '').trim()) {
  throw new Error('expected consecutive stylesheets before the module scripts');
}
if (html.slice(start, end).replace(moduleTag, '').trim()) {
  throw new Error('expected the module script tags to form one consecutive group');
}

const { outputFiles } = await build({
  absWorkingDir: resolve(web, ".."),
  stdin: {
    contents: modules.map(([, name]) => 'import ' + JSON.stringify('./' + name) + ';').join('\n'),
    resolveDir: web,
  },
  bundle: true,
  format: 'esm',
  // WebKit parses this entire module before the first shell can open.
  // Fold redundant syntax as well as local bindings. Keep public property
  // names, including the native IPC payloads and diagnostic entry points.
  minifyIdentifiers: true,
  minifySyntax: true,
  minifyWhitespace: true,
  charset: 'utf8',
  outfile: 'aether.js',
  write: false,
});

const assets = new Map();
for (const name of (await readdir(web, { recursive: true, withFileTypes: true }))
  .filter(entry => entry.isFile())
  .map(entry => relative(web, join(entry.parentPath, entry.name)))
  .sort()) {
  assets.set(name, await readFile(join(web, name)));
}
// Put both requests in the head. WebKit can fetch the module while parsing
// the workbench markup. Module execution still waits for the full document.
const bundledHtml = html.slice(0, firstStyle) +
  '<link rel="stylesheet" href="aether.css">\n<script type="module" src="aether.js"></script>' +
  html.slice(afterStyles, start) + html.slice(end);
assets.set('index.html', Buffer.from(bundledHtml));
if (assets.has('aether.js') || assets.has('aether.css') || outputFiles.length !== 1) {
  throw new Error('frontend bundle would overwrite an asset or unexpectedly has multiple outputs');
}
// Preserve the original cascade and relative URLs without rewriting CSS.
const css = styles.map(([, name]) => {
  const source = assets.get(name).toString('utf8');
  if (/@(?:charset|namespace|import)\b/i.test(source)) {
    throw new Error('cannot concatenate stylesheet with a file-scoped directive: ' + name);
  }
  return source;
}).join('\n');
assets.set('aether.css', Buffer.from(css));
assets.set('aether.js', outputFiles[0].contents);

const hash = createHash('sha256');
for (const [name, contents] of assets) {
  hash.update(JSON.stringify([name, contents.length])).update(contents);
}
const destination = join(output, hash.digest('hex'));
await mkdir(output, { recursive: true });
const temporary = await mkdtemp(join(output, '.frontend-'));
try {
  for (const [name, contents] of assets) {
    const file = join(temporary, name);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, contents);
  }
  try {
    await rename(temporary, destination);
  } catch (error) {
    // Concurrent release builds can generate the same complete asset tree.
    if (error.code !== 'EEXIST' && error.code !== 'ENOTEMPTY') throw error;
  }
} finally {
  await rm(temporary, { recursive: true, force: true });
}

config.build = { ...config.build, frontendDist: destination };
console.log(JSON.stringify(config));
