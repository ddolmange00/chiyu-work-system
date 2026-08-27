import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  createEmbeddedServerEnvironment,
  createEmbeddedServerSecrets,
  embeddedDatabaseUrl,
  needsEmbeddedPublicDataImport,
  parseEmbeddedPublicDataVersion,
  parseEmbeddedServerSecrets,
  prepareEmbeddedDatabase,
  resolveEmbeddedServerPaths
} from '../src/main/embeddedServer.js';

describe('embedded server configuration', () => {
  it('keeps database state and packaged resources in separate roots', () => {
    const paths = resolveEmbeddedServerPaths({ localAppData: 'C:\\Users\\pilot\\AppData\\Local', resourcesRoot: 'D:\\app\\resources\\embedded' });
    expect(paths.postgresDataDir).toBe(path.resolve('C:\\Users\\pilot\\AppData\\Local', '치유 업무 시스템', 'server', 'postgres-data'));
    expect(paths.postgresRuntimeDir).toBe(path.resolve('D:\\app\\resources\\embedded', 'postgresql'));
    expect(paths.publicDataDir).toBe(path.resolve('D:\\app\\resources\\embedded', 'server', 'public-data'));
  });

  it('creates validated 32-byte keys and a URL-safe database connection', () => {
    const secrets = createEmbeddedServerSecrets();
    expect(parseEmbeddedServerSecrets(JSON.stringify(secrets))).toEqual(secrets);
    expect(Buffer.from(secrets.aLayerKeyB64, 'base64')).toHaveLength(32);
    expect(Buffer.from(secrets.blindIndexKeyB64, 'base64')).toHaveLength(32);
    expect(embeddedDatabaseUrl({ ...secrets, dbPassword: 'a/b+c=' }, 55432)).toContain('a%2Fb%2Bc%3D');
  });

  it('builds a production environment rooted in packaged resources', () => {
    const secrets = createEmbeddedServerSecrets();
    const paths = resolveEmbeddedServerPaths({ localAppData: 'C:\\local', resourcesRoot: 'C:\\resources\\embedded' });
    const env = createEmbeddedServerEnvironment({ secrets, paths, pgPort: 55442, apiPort: 43120 });
    expect(env.APP_ENV).toBe('production');
    expect(env.API_PORT).toBe('43120');
    expect(env.DATABASE_URL).toContain(':55442/chiyu_demo');
    expect(env.CHIIYU_PUBLIC_DATA_ROOT).toBe(paths.publicDataDir);
  });

  it('refreshes public archive data exactly when the packaged content version changes', () => {
    const version='a'.repeat(64);const nextVersion='b'.repeat(64);
    expect(parseEmbeddedPublicDataVersion(JSON.stringify({format:2,publicDataVersion:version}))).toBe(version);
    expect(()=>parseEmbeddedPublicDataVersion(JSON.stringify({format:1,publicDataVersion:version}))).toThrow('EMBEDDED_PUBLIC_DATA_MANIFEST_INVALID');
    expect(needsEmbeddedPublicDataImport(null,version)).toBe(true);
    expect(needsEmbeddedPublicDataImport({format:2},version)).toBe(true);
    expect(needsEmbeddedPublicDataImport({format:3,publicDataVersion:version},version)).toBe(false);
    expect(needsEmbeddedPublicDataImport({format:3,publicDataVersion:version},nextVersion)).toBe(true);
  });

  it('imports a new bundled archive once without rebuilding or clearing the existing database', async () => {
    const root=await mkdtemp(path.join(os.tmpdir(),'chiyu-embedded-version-test-'));
    try{
      const resourcesRoot=path.join(root,'resources');const paths=resolveEmbeddedServerPaths({localAppData:root,resourcesRoot,dataRootOverride:path.join(root,'state')});
      const required=[
        ...['postgres.exe','initdb.exe','pg_ctl.exe','createdb.exe','psql.exe'].map(file=>path.join(paths.postgresRuntimeDir,'bin',file)),
        path.join(paths.serverRuntimeDir,'dist','src','server.js'),path.join(paths.serverRuntimeDir,'scripts','migrate.mjs'),path.join(paths.serverRuntimeDir,'scripts','seed-core.mjs'),
        path.join(paths.serverRuntimeDir,'scripts','import-existing-public-data.mjs'),path.join(paths.serverRuntimeDir,'scripts','lib','public-archive-upsert.mjs'),path.join(paths.postgresDataDir,'PG_VERSION')
      ];
      for(const file of required){await mkdir(path.dirname(file),{recursive:true});await writeFile(file,'fixture','utf8')}
      const version='1'.repeat(64);await writeFile(path.join(paths.serverRuntimeDir,'runtime.json'),JSON.stringify({format:2,publicDataVersion:version}),'utf8');
      const secrets={...createEmbeddedServerSecrets(),ownerDeviceToken:'fixture-owner-device-token'};const scripts:string[]=[];let savedTokens=0;
      const common={paths,pgPort:55489,apiPort:43189,loadSecrets:async()=>secrets,saveSecrets:async()=>undefined,saveOwnerDeviceToken:async()=>{savedTokens++},runNodeScript:async(scriptPath:string)=>{scripts.push(path.basename(scriptPath))},runCommand:async(_command:string,args:string[])=>args.includes('-tAc')?{code:0,stdout:'1\n',stderr:''}:{code:0,stdout:'',stderr:''}};
      const first=await prepareEmbeddedDatabase(common);expect(first.publicDataImported).toBe(true);expect(scripts).toEqual(['migrate.mjs','seed-core.mjs','import-existing-public-data.mjs']);
      scripts.length=0;const second=await prepareEmbeddedDatabase(common);expect(second.publicDataImported).toBe(false);expect(scripts).toEqual(['migrate.mjs']);
      const nextVersion='2'.repeat(64);await writeFile(path.join(paths.serverRuntimeDir,'runtime.json'),JSON.stringify({format:2,publicDataVersion:nextVersion}),'utf8');
      scripts.length=0;const upgraded=await prepareEmbeddedDatabase(common);expect(upgraded.publicDataImported).toBe(true);expect(scripts).toEqual(['migrate.mjs','import-existing-public-data.mjs']);
      const marker=JSON.parse(await readFile(paths.bootstrapMarkerPath,'utf8')) as {format:number;publicDataVersion:string};expect(marker).toMatchObject({format:3,publicDataVersion:nextVersion});expect(savedTokens).toBe(3);
    }finally{await rm(root,{recursive:true,force:true})}
  });
});
