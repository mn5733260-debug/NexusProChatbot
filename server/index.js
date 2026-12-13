import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { config, providerStatus } from './config.js';
import { createStore } from './store.js';
import { createAuth } from './auth.js';
import { AppError, fail, logError } from './lib/http.js';
import { createGroqProvider } from './providers/groq.js';
import { createImageProvider } from './providers/images.js';
import { createVideoProvider } from './providers/video.js';
import { createSearchProvider } from './providers/search.js';
import { createAuthRoutes } from './routes/auth.js';
import { createLibraryRoutes } from './routes/library.js';
import { createChatRoutes } from './routes/chat.js';
import { createMediaRoutes } from './routes/media.js';
import { createSystemRoutes } from './routes/system.js';

export async function createApp() {
  const store = await createStore(config);
  const auth = createAuth(store, config);
  const groq = createGroqProvider(config);
  const images = createImageProvider(config);
  const video = createVideoProvider(config);
  const search = createSearchProvider(config);

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Permissions-Policy', 'microphone=(self), camera=(), geolocation=()');
    res.setHeader(
      'Content-Security-Policy',
      [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: blob: https:",
        "media-src 'self' data: blob: https:",
        "connect-src 'self'",
        "font-src 'self' data:",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        "frame-ancestors 'self'",
      ].join('; '),
    );
    if (req.secure || String(req.headers['x-forwarded-proto'] || '').includes('https')) {
      res.setHeader('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
    }
    next();
  });

  app.use(express.json({ limit: '24mb' }));
  app.use(auth.attach);

  app.use('/api', createAuthRoutes({ store, config, auth }));
  app.use('/api', createLibraryRoutes({ store, config, auth }));
  app.use('/api', createChatRoutes({ store, config, auth, groq, search }));
  app.use('/api', createMediaRoutes({ store, config, auth, groq, images, video }));
  app.use('/api', createSystemRoutes({ store, auth, groq, search, images, video }));

  app.use('/api', (req, res) => fail(res, 404, 'not_found', 'That API endpoint does not exist.'));

  if (fs.existsSync(config.clientDir)) {
    app.use(
      express.static(config.clientDir, {
        index: false,
        maxAge: '1h',
        setHeaders(res, filePath) {
          if (filePath.endsWith('index.html')) res.setHeader('Cache-Control', 'no-cache');
        },
      }),
    );
    app.use((req, res, next) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return next();
      res.setHeader('Cache-Control', 'no-cache');
      return res.sendFile(path.join(config.clientDir, 'index.html'));
    });
  } else {
    app.get('/', (req, res) => {
      res.type('html').send(
        '<h1>NexusPro Chatbot API</h1><p>The web client has not been built yet. Run <code>npm run build</code> and restart the server.</p>',
      );
    });
  }

  // eslint-disable-next-line no-unused-vars
  app.use((error, req, res, next) => {
    const status = error instanceof AppError ? error.status : error?.status || 500;
    if (status >= 500) logError(store, `${req.method} ${req.path}`, error, { userId: req.user?.id || null });
    if (res.headersSent) {
      try {
        res.end();
      } catch {
        /* stream already closed */
      }
      return;
    }
    res.status(status).json({
      error: {
        code: error?.code || 'server_error',
        message:
          status >= 500 && !(error instanceof AppError)
            ? 'Something went wrong on the server. Please try again.'
            : error.message,
        hint: error?.hint || '',
      },
    });
  });

  return { app, store, config, providers: providerStatus() };
}

const isMain = process.argv[1] && import.meta.url === `file://${path.resolve(process.argv[1])}`;
if (isMain) {
  createApp()
    .then(({ app, providers }) => {
      app.listen(config.port, '0.0.0.0', () => {
        console.log(`[nexuspro] listening on 0.0.0.0:${config.port}`);
        console.log('[nexuspro] providers:', JSON.stringify(providers));
      });
    })
    .catch((error) => {
      console.error('[nexuspro] failed to start:', error);
      process.exit(1);
    });
}
