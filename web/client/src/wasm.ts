import { importModule, packageBase } from './platform.js';
import { isNode } from './storage.js';
import type { GlueModule, VerifierModules } from './verifiers.js';

/** Glue and wasm of one module: URLs (browser) or file URLs (Node). */
export interface ModuleFiles {
  glue: URL;
  wasm: URL;
}

/** Imports a wasm-bindgen `--target web` glue module and initialises it with its wasm. */
export async function loadGlue<T extends GlueModule>(files: ModuleFiles): Promise<T> {
  const glue = (await importModule(files.glue.href)) as T;
  if (isNode()) {
    const fs = await importModule('node:fs/promises');
    glue.initSync({ module: await fs.readFile(files.wasm) });
  } else {
    await glue.default({ module_or_path: files.wasm });
  }
  return glue;
}

const NAMES = { items: 'items', state: 'state', anchor: 'anchor', logs: 'verifier', openvm: 'openvm', stellar: 'stellar' } as const;

/** Modules from `files(name)`: `items`, `state`, `anchor`, `verifier` (logs), `openvm`, `stellar`. */
export function modulesFrom(files: (name: string) => ModuleFiles | Promise<ModuleFiles>): VerifierModules {
  const load = (name: string) => async () => loadGlue<any>(await files(name));
  return {
    items: load(NAMES.items),
    state: load(NAMES.state),
    anchor: load(NAMES.anchor),
    logs: load(NAMES.logs),
    openvm: load(NAMES.openvm),
    stellar: load(NAMES.stellar),
  };
}

/** Cloudflare Workers (workerd): no wasm compiled at run time, no module imported by URL. */
const isWorkers = (): boolean => (globalThis as { navigator?: { userAgent?: unknown } }).navigator?.userAgent === 'Cloudflare-Workers';

/** The package's own builds: `wasm/<name>.js` and `wasm/<name>_bg.wasm` at its root. */
export function packageModules(base?: URL): VerifierModules {
  // Located when a module is first loaded, so a failure is that module's (no-verifier), not the client's construction.
  return modulesFrom((name) => {
    if (isWorkers()) throw new Error('Cloudflare Workers load no wasm at run time: pass verifiers: compiledModules(...) with the wasm imported as modules (README)');
    const at = base ?? packageBase();
    return { glue: new URL(`wasm/${name}.js`, at), wasm: new URL(`wasm/${name}_bg.wasm`, at) };
  });
}

/** One module's glue (`wasm/<name>.js`) and its wasm (`wasm/<name>_bg.wasm`), already compiled. */
export interface CompiledModule {
  glue: GlueModule;
  wasm: WebAssembly.Module;
}

/**
 * Modules whose wasm the platform compiled ahead (Cloudflare Workers, which compile none at run
 * time: `import wasm from '@willow-network/rpc/wasm/items_bg.wasm'`), keyed as `VerifierModules`;
 * each is instantiated on first use, and its glue keeps the instance. One left out is unverifiable
 * (`no-verifier`). No promise is kept here: in Workers one made in an ended request never settles.
 */
export function compiledModules(modules: { [K in keyof VerifierModules]?: CompiledModule | (() => Promise<CompiledModule>) }): VerifierModules {
  const out: Record<string, () => Promise<any>> = {};
  for (const [name, m] of Object.entries(modules)) {
    if (!m) continue;
    out[name] = async () => {
      const { glue, wasm } = typeof m === 'function' ? await m() : m;
      glue.initSync({ module: wasm });
      return glue;
    };
  }
  return out as VerifierModules;
}

/**
 * Node: the modules of a verify page build (web/verify-dist, as build.sh writes it, with content
 * hashes in the names), for tests and for running against a page build.
 */
export function distModules(dir: string): VerifierModules {
  return modulesFrom(async (name) => {
    const fs = await importModule('node:fs');
    const path = await importModule('node:path');
    const url = await importModule('node:url');
    const files: string[] = fs.readdirSync(dir);
    const pick = (ext: string) => {
      const f = files.find((x) => new RegExp(`^${name}\\.[0-9a-f]+\\.${ext}$`).test(x));
      if (!f) throw new Error(`no ${name} module in ${dir}`);
      return url.pathToFileURL(path.join(dir, f)) as URL;
    };
    return { glue: pick('js'), wasm: pick('wasm') };
  });
}
