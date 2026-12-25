#!/usr/bin/env node
// Runs the built site against a llama.cpp model on this machine, so nothing touches the Workers AI allowance.
//   llama-server -m Meta-Llama-3.1-8B-Instruct-Q4_K_M.gguf --port 4460 -c 8192 -ngl 99
//   npm run build && node tools/local-ai/serve.mjs [port]
// Then: BASE_URL=http://localhost:<port> node tools/playtest.mjs --new --unlock 5 --level 6 "message"
import { spawn, execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const port = process.argv[2] ?? '4461';
const config = JSON.parse(readFileSync('dist/server/wrangler.json', 'utf8'));
delete config.ai;
config.services = [{ binding: 'AI', service: 'local-ai', entrypoint: 'LocalAI' }];
const file = 'dist/server/wrangler.local.json';
writeFileSync(file, JSON.stringify(config));
execFileSync('npx', ['wrangler', 'd1', 'migrations', 'apply', 'break-the-ai', '--local'], { stdio: 'ignore', env: { ...process.env, CI: '1' } });
const child = spawn('npx', ['wrangler', 'dev', '-c', file, '-c', 'tools/local-ai/wrangler.jsonc', '--port', port, '--persist-to', '.wrangler/state'], { stdio: 'inherit' });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
child.on('exit', (code) => process.exit(code ?? 0));
