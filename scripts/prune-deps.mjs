import fs from 'node:fs';
import path from 'node:path';

const rootDir = process.cwd();
const nodeModulesDir = path.join(rootDir, 'node_modules');

function removeIfExists(targetPath) {
  try {
    if (fs.existsSync(targetPath)) {
      fs.rmSync(targetPath, { recursive: true, force: true });
    }
  } catch {
    // Ignore transient permissions or lock errors
  }
}

function detectCurrentTargetNodeFilename() {
  if (process.platform !== 'linux') {
    return `${process.platform}-${process.arch}.node`;
  }
  let isMusl = false;
  try {
    const maps = fs.readFileSync('/proc/self/maps', 'latin1');
    if (/\/ld-musl-[^/\s]*\.so/.test(maps)) {
      isMusl = true;
    }
  } catch {
    isMusl = false;
  }
  return `${isMusl ? 'linuxmusl' : 'linux'}-${process.arch}.node`;
}

function pruneBetterSqlite3() {
  const sqliteDir = path.join(nodeModulesDir, 'better-sqlite3');
  if (!fs.existsSync(sqliteDir)) return;

  // Remove C/C++ amalgamation sources (already shipped as prebuilds)
  removeIfExists(path.join(sqliteDir, 'deps'));
  removeIfExists(path.join(sqliteDir, 'src'));

  // Keep only the current platform/arch prebuild binary
  const prebuildsDir = path.join(sqliteDir, 'prebuilds');
  if (fs.existsSync(prebuildsDir)) {
    const keepFile = detectCurrentTargetNodeFilename();
    const entries = fs.readdirSync(prebuildsDir);
    if (entries.includes(keepFile)) {
      for (const entry of entries) {
        if (entry !== keepFile) {
          removeIfExists(path.join(prebuildsDir, entry));
        }
      }
    }
  }
}

function pruneUnusedFirebase() {
  const firebaseScopeDir = path.join(nodeModulesDir, '@firebase');
  const keepFirebaseScope = new Set([
    'app',
    'app-check-interop-types',
    'app-types',
    'auth',
    'auth-interop-types',
    'auth-types',
    'component',
    'eslint-plugin-security-rules',
    'firestore',
    'firestore-types',
    'logger',
    'storage',
    'storage-types',
    'util',
    'webchannel-wrapper',
  ]);

  if (fs.existsSync(firebaseScopeDir)) {
    for (const entry of fs.readdirSync(firebaseScopeDir)) {
      if (!keepFirebaseScope.has(entry)) {
        removeIfExists(path.join(firebaseScopeDir, entry));
      }
    }
  }

  // @opentelemetry/* is only pulled in by @firebase/crashlytics
  removeIfExists(path.join(nodeModulesDir, '@opentelemetry'));
  // @grpc/* and websocket-driver/faye-websocket are only for unused @firebase/database or Node Firestore
  removeIfExists(path.join(nodeModulesDir, '@grpc'));
  removeIfExists(path.join(nodeModulesDir, 'web-vitals'));
  removeIfExists(path.join(nodeModulesDir, 'websocket-driver'));
  removeIfExists(path.join(nodeModulesDir, 'websocket-extensions'));
  removeIfExists(path.join(nodeModulesDir, 'faye-websocket'));

  const firebaseDir = path.join(nodeModulesDir, 'firebase');
  if (fs.existsSync(firebaseDir)) {
    const keepFirebaseRoot = new Set(['package.json', 'app', 'auth', 'firestore', 'storage']);
    for (const entry of fs.readdirSync(firebaseDir)) {
      if (!keepFirebaseRoot.has(entry)) {
        removeIfExists(path.join(firebaseDir, entry));
      }
    }
  }

  const firestoreDistDir = path.join(firebaseScopeDir, 'firestore', 'dist');
  if (fs.existsSync(firestoreDistDir)) {
    removeIfExists(path.join(firestoreDistDir, 'intermediate'));
    removeIfExists(path.join(firestoreDistDir, 'lite'));
    removeIfExists(path.join(firestoreDistDir, 'pipelines_extra_lib.txt'));
    for (const entry of fs.readdirSync(firestoreDistDir)) {
      if (
        entry.includes('.node.') ||
        entry.endsWith('.rn.js') ||
        entry.endsWith('.cjs.js')
      ) {
        removeIfExists(path.join(firestoreDistDir, entry));
      }
    }
  }

  const authDistDir = path.join(firebaseScopeDir, 'auth', 'dist');
  if (fs.existsSync(authDistDir)) {
    for (const subdir of [
      'web-extension-esm',
      'cordova',
      'rn',
      'web-extension-cjs',
      'browser-cjs',
      'node',
      'node-esm',
      'src',
      'test',
      'index.webworker.js',
    ]) {
      removeIfExists(path.join(authDistDir, subdir));
    }
  }
}

function pruneLucideReact() {
  const lucideDir = path.join(nodeModulesDir, 'lucide-react');
  if (!fs.existsSync(lucideDir)) return;
  removeIfExists(path.join(lucideDir, 'dynamicIconImports.d.ts'));
  removeIfExists(path.join(lucideDir, 'dynamic.d.ts'));

  const lucideDistDir = path.join(lucideDir, 'dist');
  if (!fs.existsSync(lucideDistDir)) return;
  removeIfExists(path.join(lucideDistDir, 'umd'));
  removeIfExists(path.join(lucideDistDir, 'cjs'));
  removeIfExists(path.join(lucideDistDir, 'lucide-react.suffixed.d.ts'));
  removeIfExists(path.join(lucideDistDir, 'lucide-react.prefixed.d.ts'));
}

function pruneGoogleGenAi() {
  const genaiDistDir = path.join(nodeModulesDir, '@google', 'genai', 'dist');
  if (!fs.existsSync(genaiDistDir)) return;
  removeIfExists(path.join(genaiDistDir, 'web'));
  removeIfExists(path.join(genaiDistDir, 'vertex_internal'));
  removeIfExists(path.join(genaiDistDir, 'tokenizer'));
  removeIfExists(path.join(genaiDistDir, 'index.cjs'));
  removeIfExists(path.join(genaiDistDir, 'node', 'index.cjs'));
}

function pruneMiscSources() {
  // Raw TS sources inside zod and puppeteer-core are unused at runtime/build time
  removeIfExists(path.join(nodeModulesDir, 'zod', 'src'));
  removeIfExists(path.join(nodeModulesDir, 'zod', 'v4', 'locales'));
  removeIfExists(path.join(nodeModulesDir, 'puppeteer-core', 'src'));
  removeIfExists(path.join(nodeModulesDir, 'puppeteer-core', 'lib', 'es5-iife'));
  removeIfExists(path.join(nodeModulesDir, 'devtools-protocol', 'json'));
  removeIfExists(path.join(nodeModulesDir, 'devtools-protocol', 'pdl'));
  removeIfExists(path.join(nodeModulesDir, 'devtools-protocol', 'types'));

  // Remove redundant legacy ES6/ES2018/minified builds of web-streams-polyfill (Node 22 + modern browsers)
  const wspDist = path.join(nodeModulesDir, 'web-streams-polyfill', 'dist');
  if (fs.existsSync(wspDist)) {
    for (const entry of fs.readdirSync(wspDist)) {
      if (
        entry.includes('.es6.') ||
        entry.includes('.es2018.') ||
        entry.endsWith('.min.js')
      ) {
        removeIfExists(path.join(wspDist, entry));
      }
    }
  }

  // Native linux-x64 oxide is installed; wasm fallback is unused on Linux x64
  if (process.platform === 'linux' && process.arch === 'x64') {
    removeIfExists(path.join(nodeModulesDir, '@tailwindcss', 'oxide-wasm32-wasi'));
  }

  // Unused react-dom server/profiling/test bundles in SPA
  const reactDomCjs = path.join(nodeModulesDir, 'react-dom', 'cjs');
  if (fs.existsSync(reactDomCjs)) {
    for (const entry of fs.readdirSync(reactDomCjs)) {
      if (
        entry.includes('profiling') ||
        entry.includes('server') ||
        entry.includes('test-utils')
      ) {
        removeIfExists(path.join(reactDomCjs, entry));
      }
    }
  }
}

function removeMapsAndDocs(dir) {
  if (!fs.existsSync(dir)) return;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      if (entry.name === '.vite') {
        removeIfExists(fullPath);
        continue;
      }
      removeMapsAndDocs(fullPath);
    } else if (entry.isFile()) {
      const lower = entry.name.toLowerCase();
      if (
        lower.endsWith('.map') ||
        lower.endsWith('.md') ||
        lower.endsWith('.markdown') ||
        lower === 'changelog' ||
        lower === 'changelog.txt' ||
        lower === 'history' ||
        lower === 'history.txt'
      ) {
        try {
          fs.unlinkSync(fullPath);
        } catch {
          // Ignore locked files
        }
      }
    }
  }
}

if (fs.existsSync(nodeModulesDir)) {
  pruneBetterSqlite3();
  pruneUnusedFirebase();
  pruneLucideReact();
  pruneGoogleGenAi();
  pruneMiscSources();
  removeMapsAndDocs(nodeModulesDir);
}
