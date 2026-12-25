// Runs in a fresh Node process before the updater releases the rollback bundle.
// Never start the live listener, open hotel files, run backups or use a real login.
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {createApp} from './server.js';
import {openDatabase} from './database.js';
import {createPasswordRecord} from './auth.js';

const db=openDatabase(':memory:');
let listener;
try{
  const password=randomUUID();
  const app=createApp(db,{authRecord:createPasswordRecord(password)});
  listener=app.listen(0,'127.0.0.1');
  await once(listener,'listening');
  const base='http://127.0.0.1:'+listener.address().port;
  async function request(route,options={}){
    const response=await fetch(base+route,{...options,redirect:'error',signal:AbortSignal.timeout(3000)});
    if(!response.ok)throw new Error('Startup check failed at '+route);
    return response;
  }
  const status=await (await request('/api/auth/status')).json();
  if(status.enabled!==true||status.authenticated!==false)throw new Error('Login gate unavailable');
  const login=await request('/api/auth/login',{method:'POST',
    headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'owner',password})});
  const headers={cookie:login.headers.get('set-cookie').split(';')[0]};
  const page=await (await request('/',{headers})).text();
  const rooms=await (await request('/api/rooms',{headers})).json();
  if(!page.includes('id="dashboard"')||!Array.isArray(rooms)||rooms.length!==7)
    throw new Error('Reception workspace unavailable');
}finally{
  if(listener?.listening)await new Promise(resolve=>listener.close(resolve));
  db.close();
}
console.log('FORTLEDGER_STARTUP_CHECK_OK');
