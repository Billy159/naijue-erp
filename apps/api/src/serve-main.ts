import { lstat, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createNodeCredentialRequestTag } from '../../../packages/authentication/src/passwords.ts';
import { createLocalDiskCapacityAdmission } from './local-disk-capacity.ts';
import { startProductionApplicationHost } from './production-application-host.ts';
import { readProductionCredentialRequestKey } from './production-credential-key.ts';
import {
  createProductionApplicationApi,
  parseProductionServerConfiguration,
  toProductionHostConfiguration,
} from './production-provider-composition.ts';

async function readStaffCredentialTag(
  staffMaintenance: true | undefined,
  keyFile: string | undefined,
): Promise<((password: string) => string) | null> {
  if (staffMaintenance !== true) return null;
  if (!keyFile) throw new TypeError('Selected staff credentials require a stable private request key');
  const key = await readProductionCredentialRequestKey(keyFile);
  try {
    return createNodeCredentialRequestTag(key);
  } finally {
    key.fill(0);
  }
}

export async function runServeCli(args: readonly string[]): Promise<void> {
  if (args.length !== 2 || args[0] !== '--config' || !args[1]) {
    throw new TypeError('Usage: serve-main --config /abs/path/to/runtime.json');
  }
  const configPath = args[1];
  if (!path.isAbsolute(configPath) || path.resolve(configPath) !== configPath) {
    throw new TypeError('An absolute canonical runtime configuration path is required');
  }
  const info = await lstat(configPath);
  if (!info.isFile() || info.isSymbolicLink() || await realpath(configPath) !== configPath
    || info.size > 65536 || (info.mode & 0o077) !== 0) {
    throw new TypeError('Runtime configuration must be a private regular file (mode 0600, <=64 KiB)');
  }

  const raw = JSON.parse(await readFile(configPath, 'utf8'));
  const config = parseProductionServerConfiguration(raw);
  if (config.profile !== 'production-v1' && config.profile !== 'source-confirmed-native-exact35-v1') {
    throw new TypeError('serve-main requires profile production-v1 (or legacy source-confirmed-native-exact35-v1)');
  }

  const tag = await readStaffCredentialTag(config.staffMaintenance, config.staffCredentialRequestKeyFile);
  const capacity = createLocalDiskCapacityAdmission({
    paths: [config.productMedia.root, config.assets.root],
    minimumFreeBytes: 2n * 1024n * 1024n * 1024n,
  });

  let host: Awaited<ReturnType<typeof startProductionApplicationHost>> | undefined;
  let stopping = false;
  const shutdown = (signal: string): void => {
    if (stopping) return;
    stopping = true;
    process.stdout.write(JSON.stringify({ event: 'NAIJUE_HOST_STOPPING', signal }) + '\n');
    void (async () => {
      try {
        if (host) await host.close();
        else capacity.close();
      } catch (error) {
        process.stderr.write(`Shutdown error: ${error instanceof Error ? error.message : String(error)}\n`);
        process.exitCode = 1;
      }
    })();
  };

  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));

  const api = await createProductionApplicationApi(config, undefined, tag, capacity);
  if (stopping) {
    await api.close();
    return;
  }
  host = await startProductionApplicationHost({
    api,
    configuration: toProductionHostConfiguration(config),
  });
  process.stdout.write(JSON.stringify({
    event: 'NAIJUE_HOST_STARTED',
    publicOrigin: config.publicOrigin,
    listen: `${config.http.host}:${config.http.port}`,
    buildId: config.build.buildId,
    sourceCommit: config.build.sourceCommit,
  }) + '\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  void runServeCli(process.argv.slice(2)).catch(error => {
    process.stderr.write(`NAIJUE_HOST_START_FAILED: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
