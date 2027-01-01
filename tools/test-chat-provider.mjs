// Offline regression: no real Gemini or ElevenLabs traffic.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
process.env.GEMINI_API_KEY = 'offline-test-key';
delete process.env.GEMINI_CHAT_MODEL;
delete process.env.GEMINI_MODEL;
delete process.env.GEMINI_CHAT_FALLBACK_MODEL;
process.env.ELEVENLABS_API_KEY = 'offline-test-voice';
process.env.ELEVENLABS_VOICE_ID = 'offline-test-voice';
process.env.ELEVENLABS_MODEL = 'eleven_flash_v2_5';
const requests = [];
globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input.url || input.href);
    const raw = init?.body ?? (input instanceof Request ? await input.text() : '{}');
    const body = JSON.parse(raw || '{}');
    requests.push({host:url.hostname,body});
    assert.equal(url.hostname,'generativelanguage.googleapis.com','No unexpected provider request');
    return new Response(JSON.stringify({id:'v1_fixture',object:'interaction',status:'completed',model:'gemini-3.6-flash',steps:[{type:'model_output',content:[{type:'text',text:'I am Sadeq’s AI twin. My current monitoring project is Exchange Universe Monitor.'}]}]}),{status:200,headers:{'Content-Type':'application/json'}});
};
const {handler} = await import('../netlify/functions/chat.js');
const origin = 'https://rammeshgar.github.io';
const preflight = await handler({httpMethod:'OPTIONS',headers:{origin}});
assert.equal(preflight.statusCode,204);
assert.equal(preflight.headers['X-Chat-Provider'],'gemini');
assert.match(preflight.headers['X-Profile-Revision'],/^[a-f0-9]{16}$/);
const blocked = await handler({httpMethod:'OPTIONS',headers:{origin:'https://not-allowed.example'}});
assert.equal(blocked.statusCode,403);
const send = async previousInteractionId => handler({httpMethod:'POST',headers:{origin},body:JSON.stringify({message:'Which monitoring project is current?',previousInteractionId,voice:false})});
const first = await send('resp_obsolete');
assert.equal(first.statusCode,200,first.body);
assert.equal(JSON.parse(first.body).interactionId,'v1_fixture');
assert.equal(JSON.parse(first.body).audioBase64,null);
assert.equal(JSON.parse(first.body).voiceStatus,'off');
assert.equal(requests[0].body.previous_interaction_id,undefined);
assert.ok(requests[0].body.system_instruction.includes(readFileSync('netlify/functions/sadeq-source-of-truth.md','utf8').trim()));
const second = await send('v1_fixture');
assert.equal(second.statusCode,200,second.body);
assert.equal(requests[1].body.previous_interaction_id,'v1_fixture');
assert.equal(requests.length,2);
const realTimer = globalThis.setTimeout;
const success = globalThis.fetch;
const event = {httpMethod:'POST', headers:{origin}, body:JSON.stringify({message:'Test speech',voice:true})};
try {
    let attempts = 0;
    globalThis.fetch = async () => {
        attempts++;
        return new Response('{"error":{"code":429,"message":"quota","status":"RESOURCE_EXHAUSTED"}}',
            {status:429,headers:{'Content-Type':'application/json'}});
    };
    const limited = await send();
    assert.equal(limited.statusCode,429);
    assert.equal(limited.headers['Access-Control-Allow-Origin'],origin);
    assert.equal(attempts,1);
    const bodies = [];
    globalThis.fetch = async (input,init) => {
        bodies.push(JSON.parse(init?.body ?? await input.clone().text()));
        if (bodies.length === 1) return new Response('{"error":{"code":503,"message":"busy","status":"UNAVAILABLE"}}',
            {status:503,headers:{'Content-Type':'application/json'}});
        return success(input,init);
    };
    assert.equal((await send('v1_fixture')).statusCode,200);
    assert.equal(bodies.length,2);
    assert.equal(bodies[0].model,'gemini-3.1-flash-lite');
    assert.equal(bodies[1].model,'gemini-3.6-flash');
    assert.deepEqual(bodies[1],{...bodies[0],model:bodies[1].model});
    globalThis.setTimeout = (fn, ms, ...args) => realTimer(fn, [8500,10500,14000].includes(ms) ? 50 : ms, ...args);
    let cancelled = 0;
    globalThis.fetch = (input, init) => new Promise((_,reject) => {
        (init?.signal || input.signal).addEventListener('abort', () => {
            cancelled++;
            reject(new Error('aborted'));
        });
    });
    const slow = await send();
    assert.equal(slow.statusCode,504);
    assert.equal(slow.headers['Access-Control-Allow-Origin'],origin);
    assert.equal(cancelled,2);
    const hang = globalThis.fetch;
    globalThis.fetch = (input,init) => String(input).includes('api.elevenlabs.io') ? hang(input,init) : success(input,init);
    const text = await handler(event);
    assert.equal(text.statusCode,200);
    assert.ok(JSON.parse(text.body).answer);
    assert.equal(JSON.parse(text.body).audioBase64,null);
    assert.equal(JSON.parse(text.body).voiceStatus,'timeout');
    assert.equal(cancelled,3);
    globalThis.fetch = (input,init) => String(input).includes('api.elevenlabs.io') ? new Response('audio') : success(input,init);
    const ticket = JSON.parse(first.body).speechTicket;
    assert.ok(ticket?.text);
    const replay = speechTicket => handler({...event,body:JSON.stringify({speechTicket})});
    assert.equal((await replay({...ticket,text:'Unauthorized speech'})).statusCode,403);
    assert.equal((await replay({...ticket,expires:0})).statusCode,403);
    assert.ok(JSON.parse((await replay(ticket)).body).audioBase64);
    const spoken = JSON.parse((await handler(event)).body);
    assert.equal(spoken.voiceProvider,'elevenlabs');
    assert.equal(spoken.voiceStatus,'ready');
    assert.equal(spoken.speechText,spoken.answer);
    assert.ok(spoken.audioBase64);
    globalThis.fetch = (input,init) => String(input).includes('api.elevenlabs.io') ? new Response('private provider details',{status:401}) : success(input,init);
    const unavailable = JSON.parse((await handler(event)).body);
    assert.equal(unavailable.voiceStatus,'unavailable');
    assert.equal(unavailable.audioBase64,null);
    assert.ok(unavailable.answer);
} finally {
    globalThis.fetch = success;
    globalThis.setTimeout = realTimer;
}
console.log('PASS quota without retries, bounded chat and speech, CORS on error, text preservation and generated voice.');
console.log('PASS Gemini chat, actual knowledge injection, continuation, old OpenAI ID discarded, muted voice, allowed and blocked CORS.');
