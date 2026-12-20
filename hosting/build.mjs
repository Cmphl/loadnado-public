// Stage only the browser app for Cloudflare hosting. The repository root is not served.
import { cpSync, lstatSync, mkdirSync, realpathSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = realpathSync(fileURLToPath(new URL('..', import.meta.url)));
const output = join(root, 'web-dist');
const previous = lstatSync(output, { throwIfNoEntry: false });
if (previous) {
  if (!previous.isDirectory() || realpathSync(output) !== output) {
    throw new Error('web-dist must be a real directory inside this checkout.');
  }
  rmSync(output, { recursive: true });
}
mkdirSync(output);

function copyFile(relativePath, name = relativePath) {
  const source = join(root, relativePath);
  if (!lstatSync(source).isFile()) throw new Error(`Expected a regular file: ${relativePath}`);
  cpSync(source, join(output, name));
}

for (const name of ['index.html', 'styles.css', 'LICENSE', 'NOTICE', 'TERMS.md', 'CHANGELOG.md']) copyFile(name);
copyFile('hosting/_headers', '_headers');
copyFile('hosting/404.html', '404.html');

for (const [dir, filePattern] of [
  ['js', /^[a-z0-9_-]+\.js$/i],
  ['assets', /^[a-z0-9_-]+\.(?:woff2|svg|png|ico|txt)$/i],
]) {
  cpSync(join(root, dir), join(output, dir), {
    recursive: true,
    filter(source) {
      const name = basename(source);
      const entry = lstatSync(source);
      return entry.isDirectory() ? /^[a-z0-9_-]+$/i.test(name) : entry.isFile() && filePattern.test(name);
    },
  });
}

console.log('Web output ready in web-dist/');
