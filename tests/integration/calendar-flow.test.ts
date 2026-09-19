import { afterAll, beforeAll, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { buildApp } from '../../services/api/src/app.js';
import { pool } from '../../services/api/src/db.js';

const app=buildApp();
const headers={'x-device-token':'chiyu-demo-owner-device-2026'};
let eventId='';
const title=`암호화 일정 ${randomUUID().slice(0,8)}`;
const memo=`준비 메모 ${randomUUID()}`;
const startsAt=new Date(Date.now()+4*86400000).toISOString();

beforeAll(async()=>{await app.ready()});
afterAll(async()=>{if(eventId)await pool.query('delete from calendar_event where event_id=$1',[eventId]);await app.close();await pool.end()});

it('creates and lists an encrypted calendar memo',async()=>{
  const created=await app.inject({method:'POST',url:'/v1/calendar/events',headers:{...headers,'idempotency-key':randomUUID()},payload:{title,memo,startsAt,priority:'high',allDay:false}});
  expect(created.statusCode).toBe(201);eventId=created.json().event_id;
  const raw=await pool.query('select title_enc,memo_enc from calendar_event where event_id=$1',[eventId]);
  expect(JSON.stringify(raw.rows[0])).not.toContain(title);
  expect(JSON.stringify(raw.rows[0])).not.toContain(memo);
  const from=new Date(Date.now()-86400000).toISOString();const to=new Date(Date.now()+10*86400000).toISOString();
  const listed=await app.inject({method:'GET',url:`/v1/calendar?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,headers});
  expect(listed.statusCode).toBe(200);expect(listed.json().items.find((item:{event_id:string})=>item.event_id===eventId)).toMatchObject({title,memo,priority:'high',source_type:'manual'});
});

it('cancels a manual schedule without deleting its audit record',async()=>{
  const response=await app.inject({method:'PATCH',url:`/v1/calendar/events/${eventId}`,headers,payload:{status:'cancelled'}});
  expect(response.statusCode).toBe(200);expect(response.json().status).toBe('cancelled');
  const stored=await pool.query('select status,cancelled_at from calendar_event where event_id=$1',[eventId]);expect(stored.rows[0].status).toBe('cancelled');expect(stored.rows[0].cancelled_at).toBeTruthy();
});
