#!/usr/bin/env node
// Thin argv/console wrapper around ./cli.ts (all logic lives there, tested).

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { serveCaius } from '@caius/api';
import { parseArgs, runScan, runTriliumDay, runTriliumForward, runTriliumOpen, runTriliumPlanWrite, runTriliumScan } from './cli.js';

const parsed = parseArgs(process.argv.slice(2));
if ('error' in parsed) {
  console.error(parsed.error);
  process.exit(2);
}

if (parsed.command === 'scan') {
  const { output, exitCode } = runScan({ vault: parsed.vault, db: parsed.db });
  console.log(output);
  process.exit(exitCode);
} else if (parsed.command === 'scan-trilium') {
  const { output, exitCode } = await runTriliumScan(parsed, process.env.TRILIUM_ETAPI_TOKEN);
  console.log(output);
  process.exit(exitCode);
} else if (parsed.command === 'open-trilium') {
  const { output, exitCode } = await runTriliumOpen(parsed, process.env.TRILIUM_ETAPI_TOKEN);
  // Exit only after the JSON has flushed: process.exit() truncates large output to a pipe.
  process.stdout.write(`${output}\n`, () => process.exit(exitCode));
} else if (parsed.command === 'day') {
  const { output, exitCode } = await runTriliumDay(parsed, process.env.TRILIUM_ETAPI_TOKEN);
  process.stdout.write(`${output}\n`, () => process.exit(exitCode));
} else if (parsed.command === 'forward') {
  const readBatch = async (source: string) => readFileSync(source === '-' ? 0 : source, 'utf8');
  const { output, exitCode } = await runTriliumForward(parsed, process.env.TRILIUM_ETAPI_TOKEN, readBatch);
  process.stdout.write(`${output}\n`, () => process.exit(exitCode));
} else if (parsed.command !== 'serve') {
  const readBatch = async (source: string) => readFileSync(source === '-' ? 0 : source, 'utf8');
  const { output, exitCode } = await runTriliumPlanWrite(parsed, process.env.TRILIUM_ETAPI_TOKEN, readBatch);
  process.stdout.write(`${output}\n`, () => process.exit(exitCode));
} else {
  const server = await serveCaius({ root: resolve(parsed.vault), port: parsed.port });
  console.log(`Caius serving ${parsed.vault}`);
  console.log(`  → ${server.url}  (watching for changes; Ctrl-C to stop)`);
  console.log('  (build the GUI with `pnpm build`; for live UI dev use `pnpm dev:gui`)');
  const shutdown = () => {
    void server.close().then(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
