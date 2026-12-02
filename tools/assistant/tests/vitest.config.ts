import path from 'node:path';
import {defineConfig} from 'vitest/config';
export default defineConfig({resolve:{alias:{'@':path.resolve('src'),'@prisma/client':path.resolve('generated/client/index.js')}},test:{include:['tests/ipd-bridge.test.ts'],environment:'node',globalSetup:['tests/ipd-global-setup.ts'],testTimeout:60000,hookTimeout:120000,pool:'forks',poolOptions:{forks:{singleFork:true}},fileParallelism:false}});
