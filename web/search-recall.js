// One instance per pane and search surface. Never retain results, selections,
// shell attachments or native search IDs as part of a recalled query.
export function searchRecall(){
  const entries=[];
  let index=-1,draft=null;
  function edit(){index=-1;draft=null;}
  function remember(query,options){
    edit();
    if(!query||query.length>8192||/[\p{Cc}\u061c\u200e\u200f\u2028-\u202e\u2066-\u206f\ufffd]/u.test(query))return;
    const same=entries.findIndex(row=>row.query===query&&Object.keys(options).every(k=>row.options[k]===options[k]));
    if(same>=0)entries.splice(same,1);
    entries.unshift({query,options:{...options}});
    if(entries.length>50)entries.pop();
    let remaining=32768;
    for(let i=0;i<entries.length;i++){
      remaining-=entries[i].query.length;
      if(remaining<0){entries.length=i;break;}
    }
  }
  function step(older,query,options){
    if(older){
      if(index+1>=entries.length)return null;
      if(index<0)draft={query,options:{...options}};
      return entries[++index];
    }
    if(index<0)return null;
    if(index>0)return entries[--index];
    const saved=draft;
    edit();
    return saved;
  }
  return {edit,remember,step};
}
