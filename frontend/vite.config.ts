import path from 'node:path';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import basicSsl from '@vitejs/plugin-basic-ssl';

const PAGES: Record<string, string> = {
    main: 'index.html',
    admin: 'admin.html',
    // Public website: landing page, sign-up/application, legal.
    welcome: 'welcome.html',
    signup: 'signup.html',
    legal: 'legal.html',
    // A client's private viewing room (app.ateliersupport.com/room/:token).
    room: 'room.html',
};
/** Which pages each Worker serves (frontend/hosts/<site>). */
const SITES: Record<string, string[]> = {
    app: ['main', 'room'],
    admin: ['admin'],
    welcome: ['welcome', 'signup', 'legal'],
};
const pick = (names: string[]) =>
    Object.fromEntries(names.map(n => [n, path.resolve(__dirname, PAGES[n])]));

/** Dev only: a page address the app owns (/sales, /inventory…) loads the app,
 *  not the root-level source file of the same name (sales.ts). Production
 *  serves only built files, so it never had this clash. */
const appPages: Plugin = {
    name: 'app-page-addresses',
    configureServer(server) {
        server.middlewares.use((req, _res, next) => {
            const accept = req.headers.accept ?? '';
            const name = /^\/([a-z-]+)\/?(\?.*)?$/.exec(req.url ?? '')?.[1];
            // The other pages (/admin, /welcome…) keep their own HTML.
            if (req.method === 'GET' && accept.includes('text/html') && name && !(name in PAGES)) req.url = '/index.html';
            next();
        });
    },
};

/** Background removal bundles ndarray, which compiles code with new Function
 *  and so needs CSP 'unsafe-eval'. imgly only uses data/shape/get/set, so its
 *  four ndarray imports get this eval-free row-major stand-in instead. */
const IMGLY_NDARRAY = '__toESM(require_ndarray())';
const SAFE_NDARRAY = `({ default: (data, shape) => {
  const stride = shape.map((_, i) => shape.slice(i + 1).reduce((a, b) => a * b, 1));
  const at = (idx) => idx.reduce((s, v, i) => s + v * stride[i], 0);
  return { data, shape, get: (...idx) => data[at(idx)], set: (...a) => { data[at(a.slice(0, -1))] = a[a.length - 1]; } };
} })`;
/** imgly downloads the ONNX runtime's code from its CDN and runs it as a blob:
 *  script. Serve our installed copy (same version as the bundled runtime JS)
 *  from this site instead, so no third-party code runs in the app. */
const IMGLY_ORT_LOAD = 'const wasmPath = await loadAsUrl(`${baseFilePath}.wasm`, config);\n  const mjsPath = await loadAsUrl(`${baseFilePath}.mjs`, config);';
const ORT_DIST = path.resolve(__dirname, 'node_modules/onnxruntime-web/dist').replace(/\\/g, '/');
const ORT_IMPORTS = ['', '.jsep'].flatMap((v, i) => [
    `import ortWasm${i} from '${ORT_DIST}/ort-wasm-simd-threaded${v}.wasm?url';`,
    `import ortMjs${i} from '${ORT_DIST}/ort-wasm-simd-threaded${v}.mjs?url';`,
]).join('\n');
const SELF_HOSTED_ORT = 'const [wasmPath, mjsPath] = useWebGPU ? [ortWasm1, ortMjs1] : [ortWasm0, ortMjs0];';

const imglyNoEval: Plugin = {
    name: 'imgly-no-eval',
    transform(code, id) {
        if (!id.includes('@imgly/background-removal/dist/index.mjs')) return;
        const count = code.split(IMGLY_NDARRAY).length - 1;
        // A library update that changes these must fail the build, not ship eval or CDN code.
        if (count !== 4) throw new Error(`imgly-no-eval: expected 4 ndarray imports, found ${count}`);
        if (!code.includes(IMGLY_ORT_LOAD)) throw new Error('imgly-no-eval: ONNX runtime loader not found');
        return ORT_IMPORTS + '\n' + code.replaceAll(IMGLY_NDARRAY, SAFE_NDARRAY).replace(IMGLY_ORT_LOAD, SELF_HOSTED_ORT);
    },
};

export default defineConfig(({ mode }) => {
    const env = loadEnv(mode, process.cwd(), '');
    // HTTPS dev mode (VITE_HTTPS=1, see `npm run dev:phone`): serves the dev
    // server over self-signed HTTPS so the PWA can be installed on a phone
    // over the LAN — browsers only offer "Install app" on secure origins.
    const useHttps = !!env.VITE_HTTPS;
    return {
      server: {
        // This computer only. `npm run dev:phone` passes --host to open it
        // to the local network on purpose.
        ...(useHttps ? { https: {} } : {}),
        proxy: {
          // Dev API target: the deployed Worker by default, so `npm run dev`
          // works without running `wrangler dev`. Set VITE_API_PROXY in .env
          // (e.g. http://127.0.0.1:8787) to use a local worker instead.
          '/api': {
            target: env.VITE_API_PROXY || 'https://app.ateliersupport.com',
            changeOrigin: true,
          },
        },
      },
      preview: {
        allowedHosts: true,
      },
      // Separate pages: the organization app (index.html), the provider control
      // centre (admin.html) and the public website, so none ships the others' code.
      // Each is also its own Worker on its own address: scripts/build-sites.mjs
      // sets SITE and builds each one into dist/<site> on its own.
      build: {
        ...(SITES[process.env.SITE ?? ''] ? { outDir: `dist/${process.env.SITE}`, emptyOutDir: true } : {}),
        rollupOptions: {
          input: pick(SITES[process.env.SITE ?? ''] ?? Object.keys(PAGES)),
        },
      },
      // The catalog PDF generator runs in a module worker that code-splits
      // (jsPDF's lazy plugins, background removal, onnxruntime). Vite's default
      // worker format, iife, can't code-split and fails the build.
      worker: {
        format: 'es',
        plugins: () => [imglyNoEval],
      },
      // Static files (sw.js, icon.png, PWA screenshots) live in public/ and are
      // copied to the dist root as-is. Do NOT strip .wasm files from
      // dist/assets: @imgly/background-removal needs the ONNX Runtime WASM.
      plugins: [react(), tailwindcss(), appPages, imglyNoEval, ...(useHttps ? [basicSsl()] : [])],
      resolve: {
        alias: {
          '@': path.resolve(__dirname, '.'),
        }
      }
    };
});
