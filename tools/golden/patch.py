p='apps/server/src/orchestration-v2/testkit/ProviderReplayHarness.ts'
s=open(p).read()
s=s.replace('return layerWithRegistry(scenario, layerRegistry, options);','return layerWithRegistry(scenario, recordingRegistry(scenario.name, layerRegistry), options);')
s=s.replace('import ','import { recordingRegistry } from "./recordGolden.ts";\nimport ',1)
open(p,'w').write(s)
