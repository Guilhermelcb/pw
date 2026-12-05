#!/usr/bin/env node
/**
 * Add (or replace) the Vercel rewrite that proxies /api/v1 to the shared-campaign backend, so the browser talks to one
 * origin and session cookies stay first-party. Usage: node tools/deploy/vercel-api-rewrite.mjs https://<backend-host>
 * Run it once with the backend's public HTTPS origin and commit vercel.json. Remove the rewrite with --remove.
 *
 * Vercel caches external rewrites when the upstream allows it (the default for projects created since April 2026). The
 * API already sends Cache-Control: no-store on every response; the header rule below also turns rewrite caching off, so a
 * per-player response can never be served from the CDN to someone else.
 */
import { readFileSync, writeFileSync } from 'node:fs';

const file = new URL('../../vercel.json', import.meta.url);
const config = JSON.parse(readFileSync(file, 'utf8'));
const argument = process.argv[2];
const rewrites = (config.rewrites ?? []).filter((item) => item.source !== '/api/v1/:path*');
if (argument !== '--remove') {
  const origin = argument && new URL(argument);
  if (!origin || origin.protocol !== 'https:' || origin.pathname !== '/' || origin.search)
    throw Error('Pass the backend origin, for example https://pacific-atlas-api.onrender.com');
  rewrites.unshift({ source: '/api/v1/:path*', destination: origin.origin + '/api/v1/:path*' });
}
config.rewrites = rewrites;
const headers = (config.headers ?? []).filter((item) => item.source !== '/api/v1/:path*');
if (argument !== '--remove') headers.unshift({ source: '/api/v1/:path*', headers: [{ key: 'x-vercel-enable-rewrite-caching', value: '0' }] });
if (headers.length) config.headers = headers;
else delete config.headers;
writeFileSync(file, JSON.stringify(config, null, 2) + '\n');
console.log(argument === '--remove' ? 'Removed the API rewrite.' : 'vercel.json now proxies /api/v1 to ' + new URL(argument).origin + '.');
