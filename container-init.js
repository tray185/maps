'use strict';
const fs=require('node:fs');
const path=require('node:path');
if(process.getuid?.()===0){
  const root='/data',db=path.resolve(process.env.ATLAS_DB||'/data/atlas.sqlite');
  if(path.dirname(db)!==root)throw Error('Use a database in the persistent /data mount.');
  fs.mkdirSync(root,{recursive:true,mode:0o700});
  if(!fs.lstatSync(root).isDirectory())throw Error('Invalid data mount.');
  fs.chownSync(root,1000,1000);fs.chmodSync(root,0o700);
  for(const name of [db,db+'-wal',db+'-shm']){
    let stat;try{stat=fs.lstatSync(name);}catch(e){if(e.code==='ENOENT')continue;throw e;}
    if(!stat.isFile()||stat.nlink!==1)throw Error('Invalid database file.');
    fs.chownSync(name,1000,1000);fs.chmodSync(name,0o600);
  }
  process.setgroups([]);process.setgid(1000);process.setuid(1000);
}
process.umask(0o077);
