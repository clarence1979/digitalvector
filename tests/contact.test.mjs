import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {webcrypto} from 'node:crypto';
globalThis.crypto ??= webcrypto;
const source=(await readFile(new URL('../src/worker.js',import.meta.url),'utf8')).replace('import { EmailMessage } from "cloudflare:email";','class EmailMessage {constructor(from,to,raw){Object.assign(this,{from,to,raw});}}');
const {default:worker}=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
test('contact rejects missing, invalid, wrong-action, wrong-host and oversized requests before email',async()=>{
 let sent=[], calls=0, verdict={success:true,hostname:'digitalvector.com.au',action:'contact'};
 const original=globalThis.fetch;
 globalThis.fetch=async (url,options)=>{calls++;assert.match(url,/siteverify$/);assert.equal(options.body.get('secret'),'mock');return Response.json(verdict)};
 const env={TURNSTILE_SECRET:'mock',MAIL_FROM:'contact@example.com',CONTACT_TO:'info@example.com',MAIL:{send:async e=>sent.push(e)},RL_FORMS:{limit:async()=>({success:true})}};
 const form={name:'Test',email:'teacher@example.org',topic:'Consultancy',message:'Hello',company:''};
 const send=(f,e=env,origin='https://digitalvector.com.au')=>worker.fetch(new Request('https://forms.teachingtools.dev/contact',{method:'POST',headers:{origin,'cf-connecting-ip':'192.0.2.1'},body:new URLSearchParams(f)}),e);
 try{
 assert.equal((await send(form)).status,400);
 assert.equal((await send({...form,company:'bot'})).status,200);
 assert.equal((await send({...form,message:'a'.repeat(70000)})).status,400);
 assert.equal((await send(form,env,'https://example.org')).status,403);
 assert.equal((await send(form,{...env,RL_FORMS:{limit:async()=>({success:false})}})).status,429);
 assert.equal(calls,0);assert.equal(sent.length,0);
 const valid={...form,'cf-turnstile-response':'token'};
 assert.equal((await send(valid,{...env,TURNSTILE_SECRET:undefined})).status,503);
 verdict={success:false};assert.equal((await send(valid)).status,403);
 verdict={success:true,hostname:'wrong.example',action:'contact'};assert.equal((await send(valid)).status,403);
 verdict={success:true,hostname:'digitalvector.com.au',action:'list'};assert.equal((await send(valid)).status,403);
 verdict={success:true,hostname:'digitalvector.com.au'};assert.equal((await send(valid)).status,403);
 assert.equal(sent.length,0);
 verdict={success:true,hostname:'digitalvector.com.au',action:'contact'};assert.equal((await send(valid)).status,200);
 assert.equal(sent.length,1);assert.match(sent[0].raw,/Reply-To: <teacher@example.org>/);
 assert.match(Buffer.from(sent[0].raw.split('\r\n\r\n')[1],'base64').toString(),/Topic: Consultancy/);
 }finally{globalThis.fetch=original}
});