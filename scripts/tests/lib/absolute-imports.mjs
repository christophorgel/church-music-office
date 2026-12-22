/**
 * scripts/tests/lib/absolute-imports.mjs
 * Lets node tests import browser modules: the app's modules import each other by absolute paths
 * ('/src/core/parish-time.js'), which the web server resolves from the repository root. This
 * resolve hook does the same for the paths of the app's folders.
 *
 *   import { registerAbsoluteImports } from './lib/absolute-imports.mjs';
 *   registerAbsoluteImports();                       // before the first import of a browser module
 *   registerAbsoluteImports({ '/src/core/logger.js': 'export const logger = { info() {} };' });
 *
 * A stub replaces a module (by its exact specifier) with the given source, for modules that need
 * a DOM or a server. Call it once per process.
 */

import { register } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve } from 'node:path';

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

const FOLDERS = ['/src/', '/modules/', '/mobile/', '/modale/'];

/** The file URL of a repository path ('src/core/parish-time.js' or '/src/core/parish-time.js'). */
export function repoUrl(path) {
    return pathToFileURL(resolve(repoRoot, String(path).replace(/^\//, ''))).href;
}

/** @param {Record<string, string>} [stubs] specifier → module source */
export function registerAbsoluteImports(stubs = {}) {
    const stubUrls = Object.fromEntries(Object.entries(stubs).map(([spec, source]) =>
        [spec, 'data:text/javascript,' + encodeURIComponent(source)]));
    register('data:text/javascript,' + encodeURIComponent(`
        const ROOT = ${JSON.stringify(pathToFileURL(repoRoot).href)};
        const FOLDERS = ${JSON.stringify(FOLDERS)};
        const STUBS = ${JSON.stringify(stubUrls)};
        export async function resolve(spec, ctx, next) {
            if (Object.hasOwn(STUBS, spec)) return { url: STUBS[spec], shortCircuit: true };
            if (FOLDERS.some(f => spec.startsWith(f))) return next(ROOT + spec, ctx);
            return next(spec, ctx);
        }
    `));
}
