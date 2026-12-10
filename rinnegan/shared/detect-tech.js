var fs = require('fs');
var path = require('path');

var cacheDir = path.join(require('os').homedir(), '.claude', 'cache', 'rinnegan');
var cacheFile = path.join(cacheDir, 'detected-tech.json');
var CACHE_TTL = 3600000; // 1 hour

// Common utility deps — not meaningful as tech tags
var UTIL_DEPS = {
  'dotenv': 1, 'nodemon': 1, 'concurrently': 1, 'cross-env': 1,
  'rimraf': 1, 'npm-run-all': 1, 'ts-node': 1, 'tsx': 1, 'esbuild': 1,
  'eslint': 1, 'prettier': 1, 'husky': 1, 'lint-staged': 1,
  'postcss': 1, 'autoprefixer': 1,
};

function detectTech(cwd) {
  cwd = cwd || process.cwd();

  // Check cache first
  try {
    var cached = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    if (cached.cwd === cwd && Date.now() - cached.ts < CACHE_TTL) return cached.result;
  } catch (e) {}

  var tech = [];
  var unknown = [];

  // package.json detection
  var pkgPath = path.join(cwd, 'package.json');
  try {
    var pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    var allDeps = Object.assign({}, pkg.dependencies || {}, pkg.devDependencies || {});
    var depMap = {
      'astro': 'astro', '@astrojs/react': 'astro', '@astrojs/node': 'astro',
      'next': 'nextjs', 'nuxt': 'nuxt', 'svelte': 'svelte', '@sveltejs/kit': 'svelte',
      'react': 'react', 'react-dom': 'react',
      'vue': 'vue',
      'typescript': 'typescript',
      'vite': 'vite',
      'tailwindcss': 'tailwind',
      'express': 'express', 'fastify': 'fastify', 'hono': 'hono',
      'drizzle-orm': 'drizzle', 'prisma': 'prisma', '@prisma/client': 'prisma',
      'playwright': 'playwright', 'vitest': 'vitest', 'jest': 'jest',
      'shadcn-ui': 'shadcn', '@radix-ui/react-dialog': 'radix',
      'three': 'threejs', '@react-three/fiber': 'threejs',
      'framer-motion': 'framer-motion',
      'react-grid-layout': 'react-grid-layout',
      '@tanstack/react-query': 'react-query',
      '@dnd-kit/core': 'dnd-kit', '@dnd-kit/sortable': 'dnd-kit',
      'zod': 'zod',
      'react-hook-form': 'react-hook-form', '@hookform/resolvers': 'react-hook-form',
      'recharts': 'recharts',
      'wouter': 'wouter', 'react-router-dom': 'react-router',
      'date-fns': 'date-fns', 'dayjs': 'dayjs', 'luxon': 'luxon',
      'pg': 'postgres', 'better-sqlite3': 'sqlite', 'mysql2': 'mysql',
      'ws': 'websocket', 'socket.io': 'socketio',
      'clsx': 'clsx', 'class-variance-authority': 'cva',
      'lucide-react': 'lucide',
      'cmdk': 'cmdk',
      '@supabase/supabase-js': 'supabase', '@supabase/ssr': 'supabase',
      '@tiptap/react': 'tiptap', '@tiptap/starter-kit': 'tiptap', '@tiptap/pm': 'tiptap',
      'emoji-mart': 'emoji-mart', '@emoji-mart/react': 'emoji-mart', '@emoji-mart/data': 'emoji-mart',
      'expo': 'expo', 'expo-router': 'expo',
      'react-native': 'react-native', 'react-native-web': 'react-native',
      'radix-ui': 'radix', 'shadcn': 'shadcn', 'sonner': 'sonner', 'vaul': 'vaul',
      'input-otp': 'input-otp', 'next-themes': 'next-themes',
      'react-resizable-panels': 'react-resizable-panels',
      'embla-carousel-react': 'embla',
      'react-day-picker': 'react-day-picker', 'react-icons': 'react-icons',
      'react-markdown': 'react-markdown',
      '@fullcalendar/core': 'fullcalendar', '@fullcalendar/react': 'fullcalendar',
      'leaflet': 'leaflet',
      '@imgly/background-removal': 'imgly',
      'multer': 'multer',
      'drizzle-zod': 'drizzle', 'drizzle-kit': 'drizzle',
      'date-fns-tz': 'date-fns',
    };
    for (var dep in allDeps) {
      if (depMap[dep]) {
        if (tech.indexOf(depMap[dep]) === -1) tech.push(depMap[dep]);
      } else if (!UTIL_DEPS[dep]
        && !/^@types\//.test(dep)
        && !/^@radix-ui\//.test(dep)
        && !/^@tailwindcss\//.test(dep)
        && !/^@vitejs\//.test(dep)
        && !/^@astrojs\//.test(dep)
        && !/^@sveltejs\//.test(dep)
        && !/^eslint-/.test(dep)
        && !/^@tiptap\//.test(dep)
        && !/^@emoji-mart\//.test(dep)
        && !/^@supabase\//.test(dep)
        && !/^expo-/.test(dep)
        && !/^@expo\//.test(dep)
        && !/^@expo-google-fonts\//.test(dep)
        && !/^react-native-/.test(dep)
        && !/^@react-native/.test(dep)
        && !/^@dnd-kit\//.test(dep)
        && !/^@fullcalendar\//.test(dep)
        && !/^@jridgewell\//.test(dep)
        && !/^tailwind-/.test(dep)
        && !/^tailwindcss-/.test(dep)
        && !/^tw-animate/.test(dep)
        && !/^remark-/.test(dep)
        && !/^zod-/.test(dep)
      ) {
        unknown.push(dep);
      }
    }
  } catch (e) {}

  // File extension scan
  try {
    var files = fs.readdirSync(cwd);
    for (var i = 0; i < files.length; i++) {
      var f = files[i];
      if (f === 'requirements.txt' || f === 'pyproject.toml') { if (tech.indexOf('python') === -1) tech.push('python'); }
      if (f === 'Cargo.toml') { if (tech.indexOf('rust') === -1) tech.push('rust'); }
      if (f === 'go.mod') { if (tech.indexOf('go') === -1) tech.push('go'); }
      if (f === 'docker-compose.yml' || f === 'Dockerfile') { if (tech.indexOf('docker') === -1) tech.push('docker'); }
      if (f === 'astro.config.mjs' || f === 'astro.config.ts') { if (tech.indexOf('astro') === -1) tech.push('astro'); }
      if (f === 'tsconfig.json') { if (tech.indexOf('typescript') === -1) tech.push('typescript'); }
      if (f === 'vite.config.ts' || f === 'vite.config.js') { if (tech.indexOf('vite') === -1) tech.push('vite'); }
    }
  } catch (e) {}

  var result = { tech: tech, unknown: unknown };

  // Cache result
  try {
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(cacheFile, JSON.stringify({ cwd: cwd, ts: Date.now(), result: result }));
  } catch (e) {}

  return result;
}

module.exports = detectTech;

if (require.main === module) {
  var r = detectTech(process.argv[2]);
  console.log(JSON.stringify(r));
}
