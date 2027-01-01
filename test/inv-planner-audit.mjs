import assert from 'node:assert/strict';
import { test } from 'node:test';
import { state, resetState, setShipped, removeGroup, placeMany, updateItem } from '../js/core/state.js';
import { checkPiece } from '../js/core/placement-check.js';
import { supportAt, restingZ } from '../js/core/stacking.js';
import { proposeMultiPacking as pack } from '../js/core/pack/multi.js';
import { packViolations } from '../js/core/pack/validate-pack.js';
import { stackCartonsFlat as stack, heightChart } from '../js/core/pack/pallet-stack.js';
import { EQUIPMENT, truckFromEquipment } from '../js/core/equipment.js';
import { PALLET_TYPES, palletContainerFromType } from '../js/core/pallets.js';
import { loadPalletIntoTrailer } from '../js/core/state.js';
import { exceptionFlags } from '../js/core/report.js';
import { packPalletize, builtPalletBlocks } from '../js/ui/autopack-dialog.js';

const box = (id, opts = {}) => ({ id, l:10, w:10, h:10, weight:10, bearsLoad:true, canBeStacked:true, ...opts });
const truck = { id:'t', l:20, w:10, h:10, limits:{gross:100} };
const pos = (itemId, z=0, x=0) => ({itemId, truckId:'t', x, y:0, z, rot:0});
const pal = { id:'p', kind:'pallet', deck:5.5, l:48, w:40, h:60, limits:{gross:2500} };
const cartons = Array.from({length:4}, (_,i)=>box(String(i), {l:24,w:20,h:12,kind:'carton'}));
const tower = () => resetState({items:[box('a',{groupId:'g'}),box('b')], groups:[{id:'g'}],
  trucks:[{...truck,h:40},{...truck,id:'other'}], placements:[pos('a'),pos('b',10)]});
for (const [name,action,z] of [
  ['delete group',()=>removeGroup('g'),0], ['ship',()=>setShipped(['a'],true),0],
  ['batch transfer',()=>placeMany([{...pos('a'),truckId:'other'}]),0], ['resize',()=>updateItem('a',{h:6}),6],
]) test('gravity after '+name,()=>{tower(); action(); assert.equal(state.placements.get('b').z,z);});

test('air gaps are not load bearing',()=>{
  const rows = [{item:box('a',{h:9.6}),placement:pos('a')}];
  assert.equal(supportAt(box('b'),0,0,0,10,rows).fraction,0);
  assert.equal(restingZ(box('b'),0,0,0,rows),9.6);
});
test('flatbeds have a deck boundary but no roof, and a piece can tuck under a bridge',()=>{
  const args={truck:{...truck,kind:'flatbed'},item:box('a',{h:20}),x:10,y:0,z:0};
  assert.ok(checkPiece(args).valid);
  assert.ok(!checkPiece({...args,x:11}).valid);
  assert.equal(restingZ(box('b'),0,0,0,[{item:box('a'),placement:pos('a',11)}]),0);
});
for(const fillStrategy of ['loadfirst','distribute']) {
  test(fillStrategy+' honours cube caps even in split mode',()=>{
    assert.equal(pack([box('a')],[{truck,capFrac:0.25}],{fillStrategy,cohesion:'split'}).placements.length,0);
  });
  test(fillStrategy+' keeps a group whole across a weight bottleneck',()=>{
    const items = ['a','b'].map(id=>box(id,{groupId:'g'}));
    const result=pack(items,[{truck:{...truck,limits:{gross:10}}},{truck:{...truck,id:'next'}}],{fillStrategy});
    assert.deepEqual(result.placements.map(p=>p.truckId),['next','next']);
    assert.equal(pack(items,[{truck:{...truck,l:10}}],{fillStrategy}).placements.length,0);
  });
  test(fillStrategy+' tries the next selected equipment type',()=>{
    let i=0;
    const res=pack([box('a')],[],{fillStrategy,autoAdd:{max:2,cycle:2,make:()=>({...truck,id:String(++i),l:i===1?5:20})}});
    assert.equal(res.placements[0]?.truckId,'2');
    assert.equal(i,2);
  });
}
test('a two inch gap is two inches, including against existing cargo',()=>{
  const res=pack([box('b')],[{truck:{...truck,l:22},existing:[{item:box('a'),placement:pos('a')}]}],{pack:{paddingIn:2}});
  assert.equal(res.placements[0]?.x,12);
});
test('spacing changes both preview and build',()=>{
  const opts={paddingIn:2,totalCartons:4};
  const preview=heightChart(cartons[0],pal,opts);
  assert.equal(preview.perLayer,2);
  assert.equal(preview.rows[0].height,29.5);
  assert.equal(stack(cartons,pal,opts).placements.at(-1).z,12);
  assert.equal(heightChart(box('big',{l:100,w:100}),pal,opts).rows[0].fits,false);
});
test('pallet rating, gross, crush and layers bind independently',()=>{
  const p={...pal,l:10,w:10};
  for(const [base,top,deck] of [[{bearsLoad:false},{},{}],[{},{canBeStacked:false},{}],
    [{maxStackLayers:1},{},{}],[{maxWeightOnTop:9},{},{}],[{},{},{h:15}],[{},{},{limits:{gross:15}}]]) {
    assert.equal(stack([box('a',base),box('b',top)],{...p,...deck},{stacking:{noCrush:true}}).placements.length,1);
  }
});
test('carton corners still require 60% deck support at high overhang',()=>{
  const items=Array.from({length:10},(_,i)=>box(String(i),{l:24,w:20}));
  const {placements}=stack(items,pal,{allowOverhang:50});
  assert.ok(placements.length);
  for(const p of placements.filter(p=>!p.z))
    assert.ok(checkPiece({...p,item:items[+p.id],truck:pal,palletRules:true}).valid);
});
test('a diagonal pair cannot carry a centre outside its support polygon',()=>{
  const rows=[[0,6],[6,0]].map(([x,y],i)=>({item:box(i,{l:1,w:1}),placement:{...pos(i,0,x),y}}));
  assert.equal(supportAt(box('b'),0,0,0,10,rows).centroidOK,false);
});
test('heavier cartons go below lighter ones',()=>{
  const r=stack([box('a'),box('b',{weight:20})],{...pal,l:10,w:10},{stacking:{noCrush:true}});
  assert.deepEqual(r.placements.map(p=>[p.id,p.z]),[['b',0],['a',10]]);
});
test('Balance CoG targets the actual supports even with one item',()=>{
  const t={...truck,l:100,supports:[{x:10},{x:70}]};
  const result = strategy=>pack([box('a')],[{truck:t}],{pack:{strategy}}).placements[0].x;
  assert.equal(result('distribute'),35);
  assert.equal(result('nose'),0);
});
test('weight override is independent from stacking and cube limits',()=>{
  const t={...truck,limits:{gross:5}};
  const run=(ignoreWeightCap,capFrac=1)=>pack([box('a')],[{truck:t,capFrac}],{pack:{ignoreWeightCap}}).placements.length;
  assert.deepEqual([run(false),run(true),run(true,0.1)],[0,1,0]);
});
test('size arrangement biases loading order',()=>{
  const items=[box('small',{l:5}),box('big')];
  const first=sizeBias=>pack(items,[{truck}],{pack:{sizeBias}}).placements[0].itemId;
  assert.equal(first('bignose'),'big');
  assert.equal(first('bigtail'),'small');
});
test('distribution spreads freight and load-first fills the earlier trailer',()=>{
  const items=[box('a'),box('b')];
  const counts=fillStrategy=>pack(items,[{truck},{truck:{...truck,id:'t2'}}],{fillStrategy}).stats.perContainer.map(c=>c.pieces);
  assert.deepEqual(counts('loadfirst'),[2,0]);
  assert.deepEqual(counts('distribute'),[1,1]);
});
test('combined trailer settings preserve cargo, caps, cohesion and placement validity',()=>{
  const items=Array.from({length:6},(_,i)=>box(String(i),{l:10+i,w:9,h:8,groupId:i<3?'a':'b',weight:i+1}));
  const byId=new Map(items.map(it=>[it.id,it]));
  const fleet=[{truck:{...truck,l:43,w:21,h:18},capFrac:0.35},{truck:{...truck,id:'other',l:38,w:24,h:18}}];
  for(const fillStrategy of ['loadfirst','distribute']) for(const cohesion of ['whole','split'])
  for(const strategy of ['default','nose','distribute']) for(const sizeBias of ['none','bignose','bigtail'])
  for(const preventCrush of [true,false]) for(const paddingIn of [0,2]) {
    const opts={strategy,sizeBias,preventCrush,paddingIn,cogLeewayIn:paddingIn*2,clusterByGroup:cohesion==='whole'};
    const res=pack(items,fleet,{fillStrategy,cohesion,pack:opts});
    assert.deepEqual([...res.placements.map(p=>p.itemId),...res.leftovers].sort(),[...byId.keys()]);
    assert.ok(res.placements.length,JSON.stringify({fillStrategy,cohesion,opts}));
    for(const c of res.stats.perContainer) assert.ok(c.usedIn3<=c.capIn3+1e-6);
    if(cohesion==='whole') for(const g of res.stats.perGroup) assert.ok(!g.split && (!g.placed || g.placed===g.pieces));
    for(const {truck:t} of fleet) {
      const rows=res.placements.filter(p=>p.truckId===t.id).map(placement=>({placement,item:byId.get(placement.itemId)}));
      assert.deepEqual(packViolations(t,rows,new Set(byId.keys()),opts),[]);
    }
  }
});


test('loaded pallets respect closed roofs and flatbeds have no roof warning',()=>{
  const item=box('a',{kind:'carton'});
  const target={...truck,l:100,w:60};
  resetState({items:[item],trucks:[pal,target],placements:[{...pos('a'),truckId:'p'}]});
  assert.equal(loadPalletIntoTrailer('p','t').ok,false);
  assert.equal(state.placements.get('a').truckId,'p');
  target.kind='flatbed';
  assert.ok(loadPalletIntoTrailer('p','t').ok);
  assert.equal(state.placements.get('a').z,5.5);
  assert.ok(!exceptionFlags('t').get('a')?.has('roof'));
});
test('catalog equipment, all goals and pallet types',()=>{
  for(const {id} of EQUIPMENT) for(const strategy of ['default','nose','distribute']) {
    const t=truckFromEquipment(id);
    const r=pack(cartons,[{truck:t}],{pack:{strategy,restarts:0}});
    assert.equal(r.placements.length,4,id);
    const rows=r.placements.map(placement=>({item:cartons[+placement.itemId],placement}));
    assert.deepEqual(packViolations(t,rows,new Set(cartons.map(i=>i.id))),[]);
  }
  for(const {id} of PALLET_TYPES) for(const paddingIn of [0,2]) for(const allowOverhang of [0,10,25,50]) {
    const t=palletContainerFromType(id);
    const rows=[];
    const result=stack(cartons,t,{paddingIn,allowOverhang});
    assert.ok(result.placements.length);
    for(const placement of result.placements) {
      const item=cartons[+placement.id];
      assert.ok(checkPiece({truck:t,item,...placement,rows,palletRules:true}).valid,id);
      assert.equal(restingZ(item,placement.rot,placement.x,placement.y,rows),placement.z);
      rows.push({item,placement});
    }
  }
});

test('pallet type, selection, mixed sizes and auto-add control actual mutations',()=>{
  for(const autoAdd of [false,true]) {
    const active=palletContainerFromType('wood4840');
    const items=[...cartons.map(c=>({...c,groupId:'g'})),
      box('other',{kind:'carton',groupId:'g'}),box('skip',{kind:'carton',groupId:'unselected'})];
    resetState({items,trucks:[active],activeTruckId:active.id});
    const result=packPalletize({selected:new Set(['g']),palletType:'wood4040',maxTotalH:20,allowOverhang:0,autoAdd});
    assert.equal(result.palletsMade,autoAdd?3:1);
    assert.ok(!state.placements.has('skip'));
    for(const p of state.placements.values()) assert.equal(state.trucks.get(p.truckId).palletType,'wood4040');
    assert.equal(state.placements.size,autoAdd?5:2);
    assert.ok(builtPalletBlocks().every(b=>!b.bearsLoad && b.memberGroups.includes('g')));
  }
});

test('a mixed pallet links shipments under strict cohesion',()=>{
  const items=[box('pal',{groupId:'A',memberGroups:['A','B']}),box('b',{groupId:'B'})];
  const fleet=[{truck:{...truck,l:10}},{truck:{...truck,l:10,id:'second'}}];
  assert.equal(pack(items,fleet,{cohesion:'whole'}).placements.length,0);
  assert.equal(pack(items,fleet,{cohesion:'split'}).placements.length,2);
});
