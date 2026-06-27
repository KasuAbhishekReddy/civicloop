import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

// CivicLoop — local live-preview dev server.
// Runs in DEMO MODE (seeded data + simulated AI caseworker) — no API keys needed.
// If GEMINI_API_KEY is set in .env, the dev middleware below exposes /api/caseworker,
// which runs the REAL Gemini pipeline server-side (the key never reaches the browser).

function caseworkerApi(apiKey: string): Plugin {
  return {
    name: 'civicloop-caseworker-api',
    apply: 'serve', // dev only; production deploy (AI Studio) runs its own server
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url !== '/api/caseworker' || req.method !== 'POST') return next();
        res.setHeader('content-type', 'application/json');
        if (!apiKey) {
          res.statusCode = 501;
          return res.end(JSON.stringify({ error: 'no_key' }));
        }
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', async () => {
          try {
            const { runRealCaseworker } = await import('./server/caseworker.mjs');
            const result = await runRealCaseworker(JSON.parse(body || '{}'), apiKey);
            res.end(JSON.stringify(result));
          } catch (e) {
            res.statusCode = 500;
            res.end(JSON.stringify({ error: String((e as Error)?.message || e) }));
          }
        });
      });
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), ''); // '' = load ALL vars (incl. non-VITE_ server-only keys)
  const raw = env.GEMINI_API_KEY || '';
  const geminiKey = raw.trim() && !raw.includes('your-') ? raw.trim() : ''; // ignore the placeholder
  return {
    plugins: [react(), caseworkerApi(geminiKey)],
    server: { port: 5173, host: true, open: false, strictPort: false },
  };
});
