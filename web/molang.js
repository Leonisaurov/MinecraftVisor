// Whitelisted expression interpreter, no eval/Function, statements or property access.
const limit=1e6,rad=Math.PI/180;
const functions=Object.freeze({
 'math.sin':[1,x=>Math.sin(x*rad)],'math.cos':[1,x=>Math.cos(x*rad)],
 'math.abs':[1,Math.abs],'math.floor':[1,Math.floor],'math.ceil':[1,Math.ceil],
 'math.sqrt':[1,x=>Math.sqrt(Math.max(0,x))],'math.min':[2,Math.min],'math.max':[2,Math.max],
 'math.clamp':[3,(x,a,b)=>Math.max(a,Math.min(b,x))],
 'math.lerp':[3,(a,b,t)=>a+(b-a)*t]
});
const queries=new Set(['anim_time','key_frame_lerp_time','is_resting','target_x_rotation','target_y_rotation']);
const checked=x=>{if(!Number.isFinite(x)||Math.abs(x)>limit)throw Error('Molang numeric limit');return x;};
export function compileMolang(source){
  if(typeof source!=='string'||source.length>1024)throw Error('invalid Molang expression');
  const tokens=[];let rest=source.trim();
  while(rest){
    const m=/^(?:(\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?[fF]?|[a-zA-Z_][a-zA-Z_0-9]*(?:\.[a-zA-Z_][a-zA-Z_0-9]*)*|\|\||&&|==|!=|<=|>=|[+\-*/%<>()!?,:])/.exec(rest);
    if(!m||tokens.length>=256)throw Error('unsupported Molang token');
    tokens.push(m[0].toLowerCase());rest=rest.slice(m[0].length).trimStart();
  }
  let i=0,depth=0;
  const take=t=>tokens[i]===t?(i++,true):false;
  const need=t=>{if(!take(t))throw Error('expected '+t);};
  function primary(){
    if(take('(')){const x=expression(0);need(')');return x;}
    const t=tokens[i++];
    if(t===undefined)throw Error('missing Molang operand');
    if(/^(?:\d|\.\d)/.test(t)){const n=checked(Number(t.replace(/f$/,'')));return ()=>n;}
    if(t.startsWith('q.')||t.startsWith('query.')){
      const key=t.split('.')[1];
      if(t.split('.').length!==2||!queries.has(key))throw Error('unsupported query '+t);
      return ctx=>checked(ctx[key]??0);
    }
    if(t==='math.pi')return ()=>Math.PI;
    if(Object.hasOwn(functions,t)){
      need('(');const [arity,fn]=functions[t],args=[];
      for(let j=0;j<arity;j++){if(j)need(',');args.push(expression(0));}need(')');
      return ctx=>checked(fn(...args.map(f=>f(ctx))));
    }
    throw Error('unsupported Molang identifier '+t);
  }
  const precedence={'||':1,'&&':2,'==':3,'!=':3,'<':4,'<=':4,'>':4,'>=':4,'+':5,'-':5,'*':6,'/':6,'%':6};
  function combine(op,a,b){
    if(op==='&&')return c=>a(c)&&b(c)?1:0;
    if(op==='||')return c=>a(c)||b(c)?1:0;
    return c=>{
      const x=a(c),y=b(c);
      switch(op){
        case '+':return checked(x+y);case '-':return checked(x-y);case '*':return checked(x*y);
        case '/':return y===0?0:checked(x/y);case '%':return y===0?0:checked(x%y);
        case '==':return +(x===y);case '!=':return +(x!==y);
        case '<':return +(x<y);case '<=':return +(x<=y);case '>':return +(x>y);case '>=':return +(x>=y);
      }
      throw Error('unsupported operator');
    };
  }
  function expression(min){
    if(++depth>32)throw Error('Molang nesting limit');
    let a;
    if(take('-')){const b=expression(7);a=c=>checked(-b(c));}
    else if(take('+'))a=expression(7);
    else if(take('!')){const b=expression(7);a=c=>+!b(c);}
    else a=primary();
    while(Object.hasOwn(precedence,tokens[i])&&precedence[tokens[i]]>=min){
      const op=tokens[i++],b=expression(precedence[op]+1);a=combine(op,a,b);
    }
    if(min===0&&take('?')){
      const condition=a,yes=expression(0);need(':');const no=expression(0);
      a=c=>condition(c)?yes(c):no(c);
    }
    depth--;return a;
  }
  const fn=expression(0);
  if(i!==tokens.length)throw Error('trailing Molang tokens');
  return (ctx={})=>checked(fn(ctx));
}
