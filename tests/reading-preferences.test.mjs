import test from 'node:test';
import assert from 'node:assert/strict';
import {routeKey,quickEnabled,rememberRoute,preferredProvider,rememberProvider,rememberTaskProvider,suggestedModel} from '../src/readingPreferences.ts';
const values=new Map();
globalThis.localStorage={getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value)};
const provider={id:'fixture',endpoint:'https://one.example/v1/chat/completions',model:'model-a',transport:'chat_completions'};
test('automatic model selection stays online and keeps a separate history per task',()=>{
 values.clear();
 const runningElsewhere={...provider,local:true,id:'localhost'};
 const ff={...provider,id:'offline',transport:'mtranserver'};
 const candidates=[runningElsewhere,ff,provider,{...provider,id:'second'},{...provider,id:'tested'}];
 assert.equal(suggestedModel(candidates.slice(0,2),'question'),'');
 values.set('scholar.model.tested',JSON.stringify({tested:true}));
 assert.equal(suggestedModel(candidates,'discovery'),'tested');
 rememberProvider('second','discovery');
 rememberProvider('fixture','question');
 assert.equal(suggestedModel(candidates,'discovery'),'second');
 assert.equal(suggestedModel(candidates,'question'),'fixture');
 rememberTaskProvider('question','tested');
 assert.equal(suggestedModel(candidates,'question'),'tested');
 rememberTaskProvider('question','localhost');
 assert.equal(suggestedModel(candidates,'question'),'fixture');
 assert.equal(suggestedModel(candidates.slice(0,2),'question'),'');
 values.set('scholar.model.tested','unreadable');
 assert.equal(suggestedModel(candidates,'discovery'),'second');
});
test('discovery and question defaults are independent and automatic mode uses the previous preference',()=>{
 values.clear();rememberProvider('legacy');
 rememberTaskProvider('discovery','find');rememberTaskProvider('question','ask');
 assert.equal(preferredProvider('discovery'),'find');assert.equal(preferredProvider('question'),'ask');
 rememberTaskProvider('discovery','');assert.equal(preferredProvider('discovery'),'legacy');
 assert.equal(preferredProvider('question'),'ask');
});
test('remembered quick processing is scoped to the exact provider, endpoint, model and transport',()=>{
 values.clear();assert.equal(quickEnabled(provider),false);
 rememberRoute(provider,true);assert.equal(quickEnabled(provider),true);
 for(const change of [{id:'other'},{endpoint:'https://two.example/v1/chat/completions'},{model:'model-b'},{transport:'codex'}])assert.equal(quickEnabled({...provider,...change}),false);
 rememberRoute(provider,false);assert.equal(quickEnabled(provider),false);
 assert.ok(!routeKey(provider).includes('secret'));
});
test('malformed or unavailable preference storage never implies permission to send',()=>{
 values.clear();values.set('scholar.reading.quick-routes','{invalid');assert.equal(quickEnabled(provider),false);
 const original=globalThis.localStorage;
 globalThis.localStorage={getItem(){throw new Error('unavailable');},setItem(){throw new Error('unavailable');}};
 assert.equal(quickEnabled(provider),false);assert.equal(preferredProvider(),'');
 rememberRoute(provider,true);assert.equal(quickEnabled(provider),false);rememberProvider('fixture');
 globalThis.localStorage=original;
});
