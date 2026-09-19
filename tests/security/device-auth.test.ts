import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildApp } from '../../services/api/src/app.js';
import { pool } from '../../services/api/src/db.js';

const app=buildApp();
const owner={'x-device-token':'chiyu-demo-owner-device-2026'};
const staff={'x-device-token':'chiyu-demo-staff-device-2026'};
beforeAll(async()=>{await app.ready()});
afterAll(async()=>{await app.close();await pool.end()});

it('separates active, pending, and unregistered devices',async()=>{
  expect((await app.inject({method:'GET',url:'/v1/session',headers:owner})).statusCode).toBe(200);
  expect((await app.inject({method:'GET',url:'/v1/session',headers:{'x-device-token':'chiyu-demo-pending-device-2026'}})).json().error.code).toBe('DEVICE_PENDING');
  expect((await app.inject({method:'GET',url:'/v1/session',headers:{'x-device-token':'unregistered-device-token'}})).statusCode).toBe(401);
});

it('limits a staff device to assigned cases through RLS',async()=>{
  const ownerCases=(await app.inject({method:'GET',url:'/v1/cases',headers:owner})).json().items;
  const staffCases=(await app.inject({method:'GET',url:'/v1/cases',headers:staff})).json().items;
  expect(ownerCases.length).toBeGreaterThan(staffCases.length);
  expect(staffCases.every((row:{owner:string})=>row.owner==='최하늘 실무자')).toBe(true);
});

it('hides the security center from staff',async()=>expect((await app.inject({method:'GET',url:'/v1/security-center',headers:staff})).statusCode).toBe(403));

it('reveals operational names only on office or VPN devices',async()=>{
  const items=(await app.inject({method:'GET',url:'/v1/inquiries',headers:owner,remoteAddress:'203.0.113.8'})).json().items;
  const inquiry=items.find((row:{inquiry_id:string})=>row.inquiry_id==='40000000-0000-4000-8000-000000000005');
  expect(inquiry).toMatchObject({display_name:'배○○',phone_display:'010-****-2051',consultation_note:null,pii_masked:true});
});
