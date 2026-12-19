'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
test('container persistence covers DB/WAL, heals and outbox with app-owned mount point',()=>{
 const docker=fs.readFileSync('Dockerfile','utf8'),compose=fs.readFileSync('docker-compose.yml','utf8');
 assert.ok(docker.includes('RUN mkdir -p /app/data && chown -R app:app /app'));
 assert.ok(docker.indexOf('mkdir -p /app/data')<docker.indexOf('USER app'));
 assert.ok(compose.includes('chitram-data:/app/data'));
 assert.ok(compose.includes('CHITRAM_SUPABASE_SERVICE_ROLE_KEY=${CHITRAM_SUPABASE_SERVICE_ROLE_KEY:-}'));
 const runtime=docker.split('AS runtime')[1];
 for(const folder of ['lib','routes','utils']) assert.ok(runtime.includes(`COPY --from=build /app/${folder} ./`));
 assert.ok(!fs.readFileSync('.dockerignore','utf8').split(/\r?\n/).includes('lib'));
});
