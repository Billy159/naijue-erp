import path from 'node:path';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {createProductionCapacityLaunch} from './production-capacity-launch.ts';
import {startProductionApplicationHost} from './production-application-host.ts';
import {createRoot645AcceptanceApplicationApi, createPrivateStageRuntime35ApplicationApi, createProductionRuntime35ApplicationApi, parseProductionRuntime35Configuration, productionRuntime35HostConfiguration} from './production-provider-composition.ts';
import {launch, type ProductionMainDependencies} from './production-launch.ts';
import {requireRoot645Postmaster, type Root645DocumentWorkCopy} from './root645-acceptance.ts';
export {readProductionStaffCredentialRequestTag} from './production-launch.ts';
export type {ProductionMainDependencies} from './production-launch.ts';

const actualDependencies: ProductionMainDependencies = {
  createCapacity: createProductionCapacityLaunch,
  createApi: (_mode,config,capacity,tag,target,service,generation) =>
    createProductionRuntime35ApplicationApi(config,undefined,tag,capacity,target,service,generation),
  startHost: (_mode,api,config) =>
    startProductionApplicationHost({api,configuration:productionRuntime35HostConfiguration(config)}),
  writeStarted: line => { process.stdout.write(line); },
};

async function runPrivateStage(args: readonly string[]): Promise<void> {
  if (process.platform !== 'linux' || process.getuid?.() !== 61035 || process.geteuid?.() !== 61035
      || Object.keys(process.env).some(key => key.startsWith('NAIJUE_')))
    throw new TypeError('Explicit private stage process required');
  const interfaces = (await readFile('/proc/net/dev', 'utf8')).split('\n').slice(2)
    .filter(row => row.includes(':')).map(row => row.split(':', 1)[0]?.trim());
  if (interfaces.length !== 1 || interfaces[0] !== 'lo')
    throw new TypeError('Private stage requires an isolated loopback network');
  return launch('r35', args, undefined, {
    createCapacity: createProductionCapacityLaunch,
    createApi: (_mode, config, capacity) => createPrivateStageRuntime35ApplicationApi(config, capacity),
    startHost: (_mode, api, config) => startProductionApplicationHost({
      api, configuration: productionRuntime35HostConfiguration(config, true), privateStage: true,
    }),
    writeStarted: actualDependencies.writeStarted,
  }, input => parseProductionRuntime35Configuration(input, true), 'PRIVATE_STAGE_EXACT35_HOST_STARTED');
}

async function runRoot645Acceptance(args: readonly string[], documents?: Root645DocumentWorkCopy): Promise<void> {
  const mode = documents === undefined ? 'root645' : 'root645-documents';
  return launch('r35', args, undefined, {
    createCapacity: async (proof, config) => {
      await requireRoot645Postmaster(config.postgres.target.port, documents);
      return createProductionCapacityLaunch(proof, config);
    },
    createApi: (_mode, config, capacity) => createRoot645AcceptanceApplicationApi(config, capacity, documents),
    startHost: (_mode, api, config) => startProductionApplicationHost({
      api, configuration: productionRuntime35HostConfiguration(config, mode), privateStage: mode,
    }),
    writeStarted: actualDependencies.writeStarted,
  }, input => parseProductionRuntime35Configuration(input, mode),
  documents === undefined ? 'ROOT645_ACCEPTANCE_HOST_STARTED' : 'ROOT645_DOCUMENT_ACCEPTANCE_HOST_STARTED');
}

/** Called by a dedicated acceptance executable with its immutable physical pin, never by the production CLI. */
export function runRoot645DocumentAcceptance(args: readonly string[], workCopy: Root645DocumentWorkCopy): Promise<void> {
  if (typeof workCopy?.device !== 'bigint' || typeof workCopy?.inode !== 'bigint' || workCopy.device < 1n || workCopy.inode < 1n
      || !Number.isInteger(workCopy.port) || workCopy.port < 1 || workCopy.port > 65535)
    throw new TypeError('Explicit dedicated Root645 document work copy required');
  return runRoot645Acceptance(args, Object.freeze({ device: workCopy.device, inode: workCopy.inode, port: workCopy.port }));
}

export async function runProductionCli(args:readonly string[],dependencies:ProductionMainDependencies=actualDependencies):Promise<void> {
  if (args[0] === '--root645-acceptance' && dependencies === actualDependencies) return runRoot645Acceptance(args.slice(1));
  if (args[0] === '--stage35' && dependencies === actualDependencies) return runPrivateStage(args.slice(1));
  if (args[0] !== '--exact35') throw new TypeError('Explicit production --exact35 selector required');
  return launch('r35',args.slice(1),undefined,dependencies,input => {
    const config = parseProductionRuntime35Configuration(input);
    if (config.profile !== 'source-confirmed-native-exact35-production-v2')
      throw new TypeError('Production Exact35 V2 configuration required');
    return config;
  },'PRODUCTION_EXACT35_HOST_STARTED');
}
if(process.argv[1] && import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href)
  void runProductionCli(process.argv.slice(2)).catch(()=>{process.stderr.write('Production startup refused or failed; inspect private operational diagnostics\n');process.exitCode=1;});
