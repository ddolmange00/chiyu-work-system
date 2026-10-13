'use strict';
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');
const stage = path.join(root, 'office/.build/server-app');
fs.mkdirSync(path.join(stage, 'runtime'), { recursive: true });
function copy(source, destination) { fs.mkdirSync(path.dirname(destination), { recursive: true }); fs.cpSync(source, destination, { recursive: true, dereference: true }); }
for (const name of ['localVault','localCrypto','analytics','ga4','archiveStatsWorker','officeRequestContext','officeConnection','marketingCredentials','marketingRoutes','marketingRuntime','nightlyDrafts','kinCloudDraft','claudeCliRuntime','marketingPlaybook']) copy(path.join(root, 'apps/desktop/dist-main/main',name+'.js'),path.join(stage,'runtime',name+'.js'));
for (const name of ['archive-query','case-forms','case-workbook']) {
  const source = path.join(root, 'packages', name), target = path.join(stage, 'node_modules/@chiyu', name);
  copy(path.join(source,'package.json'),path.join(target,'package.json'));
  for(const directory of ['src','dist']) if(fs.existsSync(path.join(source,directory))) copy(path.join(source,directory),path.join(target,directory));
}
fs.writeFileSync(path.join(stage,'node_modules/@chiyu/archive-query/package.json'),JSON.stringify({name:'@chiyu/archive-query',type:'commonjs',main:'./dist/index.js',exports:{'.':'./dist/index.js'}}));
copy(fs.realpathSync(path.join(root,'packages/case-workbook/node_modules/xlsx')),path.join(stage,'node_modules/xlsx'));
copy(path.join(root,'office/server'),path.join(stage,'server'));
fs.writeFileSync(path.join(stage,'package.json'),JSON.stringify({name:'chiyu-office-server',version:'0.8.0-office-preview.2',private:true,type:'commonjs'}));
console.log(JSON.stringify({stage,runtime:path.join(stage,'runtime')}));
