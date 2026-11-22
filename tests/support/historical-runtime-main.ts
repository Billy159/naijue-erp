import path from 'node:path';
import {pathToFileURL} from 'node:url';
import { createProductionRuntime26FullApplicationApi, createProductionApplicationApi, parseProductionRuntimeConfiguration,
  createProductionRuntime26ApplicationApi, parseProductionRuntime26Configuration, createProductionRuntime27ApplicationApi, parseProductionRuntime27Configuration, productionRuntime27HostConfiguration, createProductionRuntime26R3ApplicationApi,
  parseProductionRuntime26R3Configuration, createProductionRuntime26R2ApplicationApi, parseProductionRuntime26R2Configuration,
  createProductionRuntime35ApplicationApi, parseProductionRuntime35Configuration, productionRuntime35HostConfiguration } from "../../apps/api/src/production-provider-composition.ts";
import type {ProductionRuntimeConfiguration, ProductionRuntime26Configuration, ProductionRuntime26R2Configuration, ProductionRuntime26R3Configuration} from "../../apps/api/src/production-provider-composition.ts";
import { startProductionApplicationHost, startProductionRuntime26ApplicationHost, startProductionRuntime26R3ApplicationHost,
  startProductionRuntime26R2ApplicationHost } from "../../apps/api/src/production-application-host.ts";

import {createProductionCapacityLaunch} from '../../apps/api/src/production-capacity-launch.ts';
import type {CapacityAdmission} from '../../apps/api/src/capacity-admission.ts';
import {launch as launchHost, type Mode, type ProductionMainDependencies} from '../../apps/api/src/production-launch.ts';
export {readProductionStaffCredentialRequestTag} from '../../apps/api/src/production-launch.ts';
export type {ProductionMainDependencies} from '../../apps/api/src/production-launch.ts';
const actualDependencies: ProductionMainDependencies = {
  createCapacity: createProductionCapacityLaunch,
  async createApi(mode,c,capacity,tag,capacityTarget,currentService,generation) {
    if(mode==='legacy')return createProductionApplicationApi(c,undefined,capacity);
    if(mode==='r27')return createProductionRuntime27ApplicationApi(c,undefined,capacity);
    if(mode==='r35')return createProductionRuntime35ApplicationApi(c,undefined,tag,capacity,capacityTarget,currentService,generation);
    if(mode==='r1')return createProductionRuntime26ApplicationApi(c,undefined,null,capacity);
    if(mode==='r2')return createProductionRuntime26R2ApplicationApi(c,undefined,null,undefined,capacity);
    if(mode==='full')return createProductionRuntime26FullApplicationApi(c,undefined,tag,capacity);
    return createProductionRuntime26R3ApplicationApi(c,undefined,tag,undefined,capacity);
  },
  async startHost(mode,api,c) {
    if(mode==='legacy')return startProductionApplicationHost({api,configuration:c as ProductionRuntimeConfiguration});
    if(mode==='r27')return startProductionApplicationHost({api,configuration:productionRuntime27HostConfiguration(c)});
    if(mode==='r35')return startProductionApplicationHost({api,configuration:productionRuntime35HostConfiguration(c)});
    if(mode==='r1')return startProductionRuntime26ApplicationHost({api,configuration:c as ProductionRuntime26Configuration});
    if(mode==='r2')return startProductionRuntime26R2ApplicationHost({api,configuration:c as ProductionRuntime26R2Configuration});
    return startProductionRuntime26R3ApplicationHost({api,configuration:c as ProductionRuntime26R3Configuration});
  },
  writeStarted:line=>{process.stdout.write(line);},
};
async function launch(mode:Mode,args:readonly string[],injected?:CapacityAdmission,dependencies=actualDependencies) {
  const parsers = {legacy:parseProductionRuntimeConfiguration, r1:parseProductionRuntime26Configuration,
    r2:parseProductionRuntime26R2Configuration, r3:parseProductionRuntime26R3Configuration, full:parseProductionRuntime26R3Configuration,
    r27:parseProductionRuntime27Configuration, r35:parseProductionRuntime35Configuration};
  return launchHost(mode,args,injected,dependencies,input=>{
    const config=parsers[mode](input);
    if(config.profile==='source-confirmed-native-exact35-production-v2') throw new TypeError('Use the production Exact35 entry');
    return config;
  },mode==='legacy'?'PRODUCTION_HOST_STARTED':mode==='r35'?'PRODUCTION_EXACT35_HOST_STARTED':mode==='r27'?'PRODUCTION_EXACT27_HOST_STARTED':`PRODUCTION_EXACT26_${mode.toUpperCase()}_HOST_STARTED`);
}
export async function runProductionMain(args:readonly string[],capacity?:CapacityAdmission,dependencies?:ProductionMainDependencies):Promise<void>{return launch('legacy',args,capacity,dependencies);}
export async function runProductionRuntime27Main(args:readonly string[],capacity?:CapacityAdmission,dependencies?:ProductionMainDependencies):Promise<void>{return launch('r27',args,capacity,dependencies);}
export async function runProductionRuntime35Main(args:readonly string[],capacity?:CapacityAdmission,dependencies?:ProductionMainDependencies):Promise<void>{return launch('r35',args,capacity,dependencies);}
export async function runProductionRuntime26Main(args:readonly string[],capacity?:CapacityAdmission,dependencies?:ProductionMainDependencies):Promise<void>{return launch('r1',args,capacity,dependencies);}
export async function runProductionRuntime26R2Main(args:readonly string[],capacity?:CapacityAdmission,dependencies?:ProductionMainDependencies):Promise<void>{return launch('r2',args,capacity,dependencies);}
export async function runProductionRuntime26R3Main(args:readonly string[],capacity?:CapacityAdmission,dependencies?:ProductionMainDependencies):Promise<void>{return launch('r3',args,capacity,dependencies);}
export async function runProductionRuntime26FullMain(args:readonly string[],capacity?:CapacityAdmission,dependencies?:ProductionMainDependencies):Promise<void>{return launch('full',args,capacity,dependencies);}
/** The executable and tests use the SAME exact dispatch. Unknown flags reject. */
export async function runHistoricalCli(args:readonly string[],dependencies?:ProductionMainDependencies):Promise<void>{
  const selectors={'--exact35':'r35','--exact27':'r27','--exact26-r1':'r1','--exact26-r2':'r2','--exact26-r3':'r3','--exact26-full':'full'} as const;
  if(args[0]?.startsWith('--')){const mode=selectors[args[0] as keyof typeof selectors];if(!mode)throw new TypeError('Explicit production selector required');return launch(mode,args.slice(1),undefined,dependencies);}
  return launch('legacy',args,undefined,dependencies);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  void runHistoricalCli(process.argv.slice(2)).catch(() => {
    process.stderr.write('Historical local startup refused or failed\n');
    process.exitCode = 1;
  });
}
