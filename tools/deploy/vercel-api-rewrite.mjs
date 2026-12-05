#!/usr/bin/env node
/**
 * Add (or replace) the Vercel rewrite that proxies /api/v1 to the shared-campaign backend, so the browser talks to one
 * origin and session cookies stay first-party. Usage: node tools/deploy/vercel-api-rewrite.mjs https://<backend-host>
 * Run it once with the backend's public HTTPS origin and commit vercel.json. Remove the rewrite with --remove.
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
writeFileSync(file, JSON.stringify(config, null, 2) + '\n');
console.log(argument === '--remove' ? 'Removed the API rewrite.' : 'vercel.json now proxies /api/v1 to ' + new URL(argument).origin + '.');
