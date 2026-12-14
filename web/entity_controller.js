import {compileMolang} from './molang.js';
import {mixClips} from './entity_pose.js';
export function compileController(data,clips){
  if(!data||!data.states||typeof data.states!=='object'||Array.isArray(data.states)||
     Object.keys(data).some(k=>!['initial_state','states'].includes(k)))throw Error('unsupported animation controller');
  const entries=Object.entries(data.states),states=new Map();
  if(!entries.length||entries.length>64)throw Error('controller state limit');
  const initial=data.initial_state??'default';
  for(const [name,row] of entries){
    if(!row||Object.keys(row).some(k=>!['animations','transitions'].includes(k)))throw Error('unsupported controller state');
    const animations=row.animations??[],transitions=row.transitions??[];
    if(!Array.isArray(animations)||animations.length>8||!Array.isArray(transitions)||transitions.length>64)throw Error('controller list limit');
    const anim=animations.map(entry=>{
      const pairs=typeof entry==='string'?[[entry,1]]:Object.entries(entry);
      if(pairs.length!==1)throw Error('invalid clip alias');
      const [alias,weight]=pairs[0],clip=clips.get(alias);
      if(!clip||clip.clock==='distance')throw Error('unknown clip or unsupported distance clock');
      return {clip,weight:typeof weight==='number'?()=>weight:compileMolang(weight)};
    });
    const edges=transitions.map(entry=>{
      const pairs=Object.entries(entry);
      if(pairs.length!==1)throw Error('invalid transition');
      const [dest,condition]=pairs[0];return {dest,test:compileMolang(condition)};
    });
    states.set(name,{anim,edges});
  }
  if(!states.has(initial)||[...states.values()].some(s=>s.edges.some(e=>!states.has(e.dest))))throw Error('unknown state');
  let state=initial,entered=null,last=null,lastKey=null;
  return {controller:true,clock:'preview',get state(){return state;},reset(){state=initial;entered=null;last=null;lastKey=null;},sample(t,ctx={}){
    if(!Number.isFinite(t)||t<0||t>1e6)throw Error('invalid controller time');
    if(last!==null&&t<last)this.reset();
    if(entered===null)entered=t;
    const key=[ctx.is_resting??0,ctx.target_x_rotation??0,ctx.target_y_rotation??0].join(',');
    if(t!==last||key!==lastKey){
      const env={...ctx,anim_time:t-entered};
      const edge=states.get(state).edges.find(e=>e.test(env)!==0);
      if(edge&&edge.dest!==state){state=edge.dest;entered=t;}
      last=t;lastKey=key;
    }
    const env={...ctx,anim_time:t-entered};
    const layers=states.get(state).anim.map(a=>({clip:a.clip,weight:Math.max(0,Math.min(1,a.weight(env)))}));
    return layers.length?mixClips(layers).sample(t-entered,ctx):Object.create(null);
  }};
}
