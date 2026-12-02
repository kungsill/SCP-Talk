import {execFileSync} from 'node:child_process';
import {mkdtempSync} from 'node:fs';
import path from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';
let pg:EmbeddedPostgres|null=null;
export async function setup(){
 const dir=mkdtempSync(path.resolve('../ipd-assistant-test-pg-'));
 pg=new EmbeddedPostgres({databaseDir:dir,user:'assistant_test',password:'disposable_test_only',port:15444,persistent:true,onLog:()=>{},initdbFlags:['--encoding=UTF8','--locale=C']});
 await pg.initialise();await pg.start();await pg.createDatabase('assistant_test');
 const url='postgresql://assistant_test:disposable_test_only@127.0.0.1:15444/assistant_test?schema=public';
 process.env.DATABASE_URL=url;process.env.AUTH_SECRET='assistant-integration-test-0123456789abcdef';
 process.env.APP_BASE_URL='https://ipd.example.test';process.env.SCP_ASSISTANT_BRIDGE_IPD='assistant-ipd-integration-secret-not-production-12345';process.env.SCP_ASSISTANT_ALLOW_REQUESTS='true';
 execFileSync(process.execPath,[path.resolve('node_modules/prisma/build/index.js'),'migrate','deploy','--schema',path.resolve('prisma/schema.prisma')],{env:{...process.env,DATABASE_URL:url},stdio:'pipe'});
}
export async function teardown(){await pg?.stop()}
