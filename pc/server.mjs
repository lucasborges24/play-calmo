#!/usr/bin/env node
// Play Calmo no PC: serviço local que
//  1. serve o build web (dist-web/) com os cabeçalhos de isolamento que o SQLite do navegador exige;
//  2. faz o login Google pelo fluxo de app Desktop (loopback + PKCE) e guarda o refresh token
//     fora do navegador, em ~/.config/play-calmo/ (modo 0600);
//  3. entrega access tokens só para a própria página (mesma origem).
// Sem dependências: Node >= 20.

import { createHash, randomBytes } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { createReadStream } from 'node:fs';
import { chmod, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createFeed } from './feed.mjs';

const HOST = '127.0.0.1';
const PORT = Number(process.env.PLAY_CALMO_PORT ?? 8765);
const ORIGIN = `http://${HOST}:${PORT}`;
const REDIRECT_URI = `${ORIGIN}/auth/callback`;
const SCOPES = ['openid', 'email', 'profile', 'https://www.googleapis.com/auth/youtube.readonly'];

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const WEB_DIR = resolve(process.env.PLAY_CALMO_WEB_DIR ?? join(ROOT, 'dist-web'));
const CONFIG_DIR = resolve(
  process.env.PLAY_CALMO_CONFIG_DIR ?? join(homedir(), '.config', 'play-calmo'),
);
const CONFIG_FILE = join(CONFIG_DIR, 'config.json');
const CREDENTIALS_FILE = join(CONFIG_DIR, 'credentials.json');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.ttf': 'font/ttf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

const pendingLogins = new Map(); // state -> { verifier, createdAt }
let cachedAccess = null; // { accessToken, expiresAt }

async function readJson(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function writePrivateJson(file, data) {
  await mkdir(CONFIG_DIR, { recursive: true, mode: 0o700 });
  await writeFile(file, JSON.stringify(data, null, 2), { mode: 0o600 });
  await chmod(file, 0o600);
}

async function loadConfig() {
  const config = await readJson(CONFIG_FILE);
  if (!config?.clientId || !config?.clientSecret) {
    const error = new Error(
      `Falta configurar o cliente OAuth Desktop em ${CONFIG_FILE} ({"clientId": "...", "clientSecret": "..."}).`,
    );
    error.status = 503;
    throw error;
  }
  return config;
}

function base64url(buffer) {
  return buffer.toString('base64url');
}

async function googleToken(params) {
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(
      `Google token ${response.status}: ${body.error ?? ''} ${body.error_description ?? ''}`.trim(),
    );
    error.status = response.status === 400 || response.status === 401 ? 401 : 502;
    error.googleError = body.error;
    throw error;
  }
  return body;
}

function send(res, status, body, headers = {}) {
  const payload = typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type':
      typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(payload);
}

function redirect(res, location) {
  res.writeHead(302, { Location: location, 'Cache-Control': 'no-store' });
  res.end();
}

// Só a própria página pode ler tokens: o navegador marca fetches cross-site com Sec-Fetch-Site,
// e outro processo local não tem como forjar isso dentro de um navegador.
function isSameOrigin(req) {
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin') return false;
  const origin = req.headers.origin;
  return !origin || origin === ORIGIN;
}

async function handleAuthStart(res) {
  const config = await loadConfig();
  const state = base64url(randomBytes(24));
  const verifier = base64url(randomBytes(48));
  const challenge = base64url(createHash('sha256').update(verifier).digest());
  const now = Date.now();
  for (const [key, value] of pendingLogins) {
    if (now - value.createdAt > 10 * 60_000) pendingLogins.delete(key);
  }
  pendingLogins.set(state, { verifier, createdAt: now });

  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.search = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: REDIRECT_URI,
    response_type: 'code',
    scope: SCOPES.join(' '),
    access_type: 'offline',
    prompt: 'consent',
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  }).toString();
  redirect(res, url.toString());
}

async function handleAuthCallback(url, res) {
  const state = url.searchParams.get('state') ?? '';
  const pending = pendingLogins.get(state);
  pendingLogins.delete(state);
  const googleError = url.searchParams.get('error');
  if (googleError || !pending) {
    redirect(res, `/sign-in?pc_auth=${encodeURIComponent(googleError ?? 'invalid_state')}`);
    return;
  }

  const config = await loadConfig();
  const tokens = await googleToken({
    client_id: config.clientId,
    client_secret: config.clientSecret,
    code: url.searchParams.get('code') ?? '',
    code_verifier: pending.verifier,
    grant_type: 'authorization_code',
    redirect_uri: REDIRECT_URI,
  });
  if (!tokens.refresh_token) {
    redirect(res, '/sign-in?pc_auth=no_refresh_token');
    return;
  }

  await writePrivateJson(CREDENTIALS_FILE, {
    refreshToken: tokens.refresh_token,
    savedAt: Date.now(),
  });
  cachedAccess = {
    accessToken: tokens.access_token,
    expiresAt: Date.now() + tokens.expires_in * 1000,
  };
  redirect(res, '/');
}

async function getAccessToken() {
  if (cachedAccess && cachedAccess.expiresAt > Date.now() + 60_000) return cachedAccess;

  const credentials = await readJson(CREDENTIALS_FILE);
  if (!credentials?.refreshToken) {
    const error = new Error('Not authenticated: no refresh token on the local server');
    error.status = 401;
    throw error;
  }
  const config = await loadConfig();
  try {
    const tokens = await googleToken({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      refresh_token: credentials.refreshToken,
      grant_type: 'refresh_token',
    });
    cachedAccess = {
      accessToken: tokens.access_token,
      expiresAt: Date.now() + tokens.expires_in * 1000,
    };
    return cachedAccess;
  } catch (error) {
    if (error.googleError === 'invalid_grant') {
      await rm(CREDENTIALS_FILE, { force: true });
      cachedAccess = null;
    }
    throw error;
  }
}

async function handleSignOut(res) {
  const credentials = await readJson(CREDENTIALS_FILE);
  const tokens = [credentials?.refreshToken, cachedAccess?.accessToken].filter(Boolean);
  await Promise.all(
    tokens.map((token) =>
      fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(token)}`, {
        method: 'POST',
      }).catch(() => undefined),
    ),
  );
  await rm(CREDENTIALS_FILE, { force: true });
  cachedAccess = null;
  send(res, 200, { ok: true });
}

async function serveStatic(url, res) {
  let pathname = decodeURIComponent(url.pathname);
  let file = normalize(join(WEB_DIR, pathname));
  if (!file.startsWith(WEB_DIR)) {
    send(res, 403, 'forbidden');
    return;
  }

  let info = await stat(file).catch(() => null);
  if (info?.isDirectory()) {
    file = join(file, 'index.html');
    info = await stat(file).catch(() => null);
  }
  if (!info) {
    // rotas do expo-router: qualquer caminho sem arquivo cai no index.html (SPA)
    file = join(WEB_DIR, 'index.html');
    info = await stat(file).catch(() => null);
    if (!info) {
      send(res, 503, `Build web não encontrado em ${WEB_DIR}. Rode: npm run pc:build`);
      return;
    }
  }

  const immutable =
    file.includes(`${join(WEB_DIR, '_expo')}`) || file.includes(`${join(WEB_DIR, 'assets')}`);
  res.writeHead(200, {
    'Content-Type': MIME[extname(file)] ?? 'application/octet-stream',
    'Content-Length': info.size,
    'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  createReadStream(file).pipe(res);
}

async function readJsonBody(req, limit = 2 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) {
      const error = new Error('payload too large');
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  } catch {
    const error = new Error('invalid json');
    error.status = 400;
    throw error;
  }
}

export const feed = createFeed({ configDir: CONFIG_DIR, getAccessToken: () => getAccessToken() });

async function handleFeed(url, req, res) {
  if (url.pathname === '/feed/videos' && req.method === 'GET') {
    const since = Number(url.searchParams.get('since') ?? 0);
    return send(res, 200, await feed.videosSince(Number.isFinite(since) ? since : 0));
  }
  if (url.pathname === '/feed/channels' && req.method === 'POST') {
    const body = await readJsonBody(req);
    return send(
      res,
      200,
      await feed.setChannels(Array.isArray(body.channels) ? body.channels : []),
    );
  }
  if (url.pathname === '/feed/refresh' && req.method === 'POST') {
    return send(res, 200, await feed.run());
  }
  return send(res, 404, { error: 'not_found' });
}

export function createPlayCalmoServer() {
  return createServer(async (req, res) => {
    // Isolamento exigido pelo SharedArrayBuffer do expo-sqlite no web.
    // credentialless (e não require-corp) para as miniaturas do i.ytimg.com carregarem.
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Embedder-Policy', 'credentialless');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    const url = new URL(req.url ?? '/', ORIGIN);
    try {
      if (url.pathname === '/auth/start' && req.method === 'GET') return await handleAuthStart(res);
      if (url.pathname === '/auth/callback' && req.method === 'GET')
        return await handleAuthCallback(url, res);

      if (url.pathname.startsWith('/auth/')) {
        if (!isSameOrigin(req)) return send(res, 403, { error: 'forbidden' });
        if (url.pathname === '/auth/token' && req.method === 'POST') {
          const access = await getAccessToken();
          return send(res, 200, access);
        }
        if (url.pathname === '/auth/status' && req.method === 'GET') {
          const credentials = await readJson(CREDENTIALS_FILE);
          return send(res, 200, { authenticated: Boolean(credentials?.refreshToken) });
        }
        if (url.pathname === '/auth/signout' && req.method === 'POST')
          return await handleSignOut(res);
        return send(res, 404, { error: 'not_found' });
      }

      if (url.pathname.startsWith('/feed/')) {
        if (!isSameOrigin(req)) return send(res, 403, { error: 'forbidden' });
        return await handleFeed(url, req, res);
      }

      if (req.method !== 'GET' && req.method !== 'HEAD')
        return send(res, 405, 'method not allowed');
      return await serveStatic(url, res);
    } catch (error) {
      const status = error.status ?? 500;
      if (status >= 500) console.error('[play-calmo]', error);
      return send(res, status, { error: error.message });
    }
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  createPlayCalmoServer().listen(PORT, HOST, () => {
    console.log(`[play-calmo] ${ORIGIN} (web: ${WEB_DIR}, config: ${CONFIG_DIR})`);
    feed.start();
  });
}
