import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { parse } from 'espree';
import { interruptTurn, withTurnControl } from '../src/turn-abort.mjs';
import { isStopCommand } from '../src/stop-command.mjs';
import { parseSessionTarget } from '../app/c/[ws]/crew/[slug]/session-msg-parse.mjs'; // send()가 `@다른크루 내용`을 세션 메시지로 가른다

const ui=await readFile(new URL('../app/c/[ws]/crew/[slug]/page.jsx',import.meta.url),'utf8');
function findFunction(source,name){
 const ast=parse(source,{ecmaVersion:'latest',sourceType:'module',ecmaFeatures:{jsx:true},range:true});
 let found;
 const visit=n=>{if(!n||typeof n!=='object')return;if(n.type==='FunctionDeclaration'&&n.id.name===name)found=source.slice(...n.range);for(const v of Object.values(n)){if(Array.isArray(v))v.forEach(visit);else if(v&&typeof v==='object')visit(v);}};
 visit(ast);assert.ok(found,name);return found;
}
// 인용(빨간펜 대체, 유건 2026-12-08) 뒤 send()는 인용 칩 목록(annotItems)과 quotesBlock을 함께 읽는다 — 실제 quotesBlock을 같이 싣는다
const SEND_SRC=findFunction(ui,'quotesBlock')+';'+findFunction(ui,'send');
const QUOTE_CTX=(items=[])=>({annotItems:items,setAnnotItems:()=>{},t:(k)=>k});
test('actual composer standalone stop bypasses busy queue, holds queued work immediately',async()=>{
 const queued=[],states=[],calls=[];
 const ctx=vm.createContext({...QUOTE_CTX(),isStopCommand,parseSessionTarget,crewList:[],busy:true,working:true,aborting:false,uploading:false,sendingNow:false,slashMatches:[],input:'멈춰줘',att:[],histIdx:{current:0},ws:'w',slug:'alpha',
  setInput:()=>{},setAtt:()=>{},setQueue:q=>queued.push(q),setQueueHeld:b=>states.push(b),setAborting:()=>{},setError:()=>{},
  api:async(url)=>calls.push(url), sendMessage:()=>{throw new Error('must not run model');}});
 vm.runInContext(findFunction(ui,'abortTurn')+';'+SEND_SRC,ctx);
 await ctx.send({preventDefault(){}});
 assert.equal(queued.length,0);assert.ok(states.every(Boolean));assert.deepEqual(calls,['/api/companies/w/chat/abort']);
});
test('actual composer preserves non-control negation and attachment messages in queue',async()=>{
 for(const [input,att] of [['멈추지마',[]],['stop',[{rel:'files/instructions.txt'}]]]){
  const queued=[];const ctx=vm.createContext({...QUOTE_CTX(),isStopCommand,parseSessionTarget,crewList:[],slug:'alpha',busy:true,working:true,uploading:false,sendingNow:false,slashMatches:[],input,att,histIdx:{current:0},setInput:()=>{},setAtt:()=>{},
   setQueue:fn=>queued.push(...fn([])),abortTurn:()=>{throw new Error('false stop');},setQueueHeld:()=>{throw new Error('false hold');}});
  vm.runInContext(SEND_SRC,ctx);await ctx.send({preventDefault(){}});assert.equal(queued[0].text,input);
 }
});
test('actual composer sends `@other-crew message` as a session message even while busy (no queue, no own turn)',async()=>{
 const queued=[],sent=[];
 const ctx=vm.createContext({...QUOTE_CTX(),isStopCommand,parseSessionTarget,crewList:[{slug:'alpha',name:'알파'},{slug:'bravo',name:'브라보'}],busy:true,working:true,uploading:false,sendingNow:false,slashMatches:[],input:'@브라보 일정 봐 줘',att:[],histIdx:{current:0},slug:'alpha',
  setInput:()=>{},setAtt:()=>{},setQueue:q=>queued.push(q),setQueueHeld:()=>{},sendMessage:()=>{throw new Error('must not run own turn');},
  sendSessionMsg:async(target,raw)=>sent.push([target,raw])});
 vm.runInContext(SEND_SRC,ctx);await ctx.send({preventDefault(){}});
 assert.equal(queued.length,0);assert.deepEqual(sent,[[{to:'bravo',toName:'브라보',message:'일정 봐 줘'},'@브라보 일정 봐 줘']]);
});
test('actual stop button holds queue before HTTP cancellation and exposes failure',async()=>{
 const states=[];const ctx=vm.createContext({aborting:false,busy:true,ws:'w',slug:'a',setQueueHeld:()=>states.push('held'),setAborting:()=>{},setError:e=>states.push(e),api:async()=>{states.push('http');throw new Error('unavailable');}});
 vm.runInContext(findFunction(ui,'abortTurn'),ctx);await ctx.abortTurn();assert.deepEqual(states,['held','http','unavailable']);
});
const route=await readFile(new URL('../app/api/companies/[ws]/chat/route.js',import.meta.url),'utf8');
test('actual authenticated chat route executes standalone stop without invoking model',async()=>{
 let cancelled=0,models=0;const saved=[];
 const ctx=vm.createContext({Response,console,isStopCommand,guardCompany:async()=>null,interruptTurn:async()=>{cancelled++;return true;},
  beginTurn:async()=> 'turn-id',nudgeSync:()=>{},loadCompany:async()=>({lang:'ko'}),chat:async()=>{models++;throw new Error('unexpected model');},appendTurn:async(...args)=>saved.push(args)});
 vm.runInContext(findFunction(route,'POST'),ctx);
 const response=await ctx.POST({json:async()=>({slug:'alpha',message:'멈춰',sessionId:'session'})},{params:Promise.resolve({ws:'w'})});
 assert.equal(response.status,200);assert.equal(cancelled,1);assert.equal(models,0);assert.match((await response.json()).reply,/중단/);assert.equal(saved.length,1);
});
test('actual route retains incomplete cancellation in response and stored conversation',async()=>{
 const saved=[];
 const ctx=vm.createContext({Response,console,isStopCommand,guardCompany:async()=>null,
  beginTurn:async()=> 'turn-id',nudgeSync:()=>{},loadCompany:async()=>({lang:'ko'}),getDelegationLimit:async()=>true /* 위임 제한 스위치 저장값(켜짐) — 라우트가 턴 시작에 읽는다 */,
  chat:async()=>{throw Object.assign(new Error('중단됨'),{aborted:true,cancellationIncomplete:true});},
  appendTurn:async(...args)=>saved.push(args)});
 vm.runInContext(findFunction(route,'POST'),ctx);
 const response=await ctx.POST({json:async()=>({slug:'alpha',message:'fixture work'})},{params:Promise.resolve({ws:'w'})});
 const result=await response.json();assert.equal(result.cancellationIncomplete,true);assert.equal(result.aborted,true);
 assert.equal(saved[0][2].cancellationIncomplete,true);
});


test('actual directive batch stops before its second side effect',async()=>{
 const source=await readFile(new URL('../src/cli-directives.mjs',import.meta.url),'utf8');
 const executed=[];
 const ctx=vm.createContext({TOOL_RESULT_BUDGET_BYTES:24000,handledByTool:()=>false /* K94 이중 실행 판정 — 다리 없는 턴 */,listAgents:async()=>[],limitsFor:()=>({relaxed:false,hop:2}) /* 위임 제한 표 — 쪽지 블록의 단계 상한(이 테스트는 schedule 지시만) */,normalizeSchedule:x=>x,toSchedule:()=>({type:'daily',time:'09:00'}),messengerOrigin:()=>null,
  addRoutine:async(_ws,data)=>{executed.push(data.title);await interruptTurn('batch','alpha',{source:'chat'});return {id:'one',schedule:{type:'daily',time:'09:00'}};}});
 vm.runInContext(findFunction(source,'runDirectives'),ctx);
 await assert.rejects(withTurnControl('batch','alpha',null,control=>ctx.runDirectives('batch','alpha',[
  {action:'schedule',title:'first',prompt:'first'},{action:'schedule',title:'second',prompt:'second'}
 ],{turnControl:control})),e=>e.aborted===true);
 assert.deepEqual(executed,['first']);
});

test('actual composer — 인용을 붙인 채 `@다른크루 내용`도 세션 메시지로 가고, 인용은 그 메시지 뒤에 함께 실린다(독립 검수 낮음)',async()=>{
 const queued=[],sent=[],cleared=[];
 const ctx=vm.createContext({...QUOTE_CTX([{quote:'원문 한 줄',note:'이거 확인'}]),setAnnotItems:v=>cleared.push(v),isStopCommand,parseSessionTarget,crewList:[{slug:'alpha',name:'알파'},{slug:'bravo',name:'브라보'}],busy:false,working:false,uploading:false,sendingNow:false,slashMatches:[],input:'@브라보 이 부분 봐 줘',att:[],histIdx:{current:0},slug:'alpha',
  setInput:()=>{},setAtt:()=>{},setQueue:q=>queued.push(q),setQueueHeld:()=>{},sendMessage:()=>{throw new Error('must not run own turn');},
  sendSessionMsg:async(target,raw)=>{sent.push([target,raw]);return true;}});
 vm.runInContext(SEND_SRC,ctx);await ctx.send({preventDefault(){}});
 assert.equal(queued.length,0);assert.equal(sent.length,1);
 assert.equal(sent[0][0].to,'bravo');assert.equal(sent[0][1],'@브라보 이 부분 봐 줘');
 assert.match(sent[0][0].message,/^이 부분 봐 줘\n\nchat\.quote\.msgHead\n\n1\. > 원문 한 줄\n   → 이거 확인$/);
 assert.equal(cleared.length,1,'보낸 뒤에만 인용 칩을 비운다');assert.equal(cleared[0].length,0); // vm 안 배열은 원형이 달라 길이로 본다
});
