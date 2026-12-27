// Match only a frozen candidate's visible endpoint. A full URL parser
// would erase explicit default ports and rewrite names and paths.
const schemes=new Set(['https','http','ws','wss','ssh','git','git+ssh','ftp','sftp','file']);
const labels=/[,，、]/u;

function port(text){
  if(!/^[0-9]+$/.test(text))return null;
  const n=Number(text);
  return n<=65535?n:null;
}

export const ipv4=value=>{
  const parts=value.split('.');
  return parts.length===4&&parts.every(p=>/^(?:0|[1-9][0-9]{0,2})$/.test(p)&&Number(p)<256);
};

function ipv6(text){
  if(!text.includes(':')||!/^[a-f0-9:.]+$/.test(text))return null;
  // Only a bracketed numeric literal reaches URL. This normalizes equivalent
  // IPv6 spellings locally, without applying URL rules to a DNS label.
  try{return new URL('http://['+text+']/').hostname;}catch{return null;}
}

function splitHost(text,bareIPv6){
  if(!text)return null;
  if(text.startsWith('[')){
    const end=text.indexOf(']');
    if(end<0)return null;
    const host=ipv6(text.slice(1,end)),tail=text.slice(end+1);
    if(!host||tail&&!tail.startsWith(':'))return null;
    const number=tail?port(tail.slice(1)):null;
    return tail&&number===null?null:{host,port:number,ip:true};
  }
  const split=text.indexOf(':');
  if(split!==text.lastIndexOf(':')){
    const host=bareIPv6&&ipv6(text);
    return host?{host,port:null,ip:true}:null;
  }
  const number=split<0?null:port(text.slice(split+1));
  if(split>=0&&number===null)return null;
  const host=(split<0?text:text.slice(0,split)).replace(/\.$/,'');
  if(/^[0-9.]+$/.test(host)){
    if(!ipv4(host))return null;
    return {host,port:number,ip:true};
  }
  if(!host.split('.').every(part=>/[\p{Alphabetic}\p{N}]/u.test(part)&&
      !part.startsWith('-')&&!part.endsWith('-')&&/^[\p{Alphabetic}\p{N}_\u0300-\u036f-]+$/u.test(part)))return null;
  return {host,port:number,ip:false};
}

function endpoint(item){
  if(item.kind==='Address')return splitHost(item.value.toLowerCase(),true)??{};
  if(item.kind!=='URL')return {};
  const value=item.value.toLowerCase(),split=value.indexOf('://');
  if(split<0)return {};
  const scheme=value.slice(0,split);
  if(!schemes.has(scheme))return {};
  const authority=value.slice(split+3).split(/[/?#]/,1)[0];
  const at=authority.indexOf('@');
  if(authority.includes('\\')||at===0||at!==authority.lastIndexOf('@')||
      (scheme==='file'&&at>=0))return {scheme};
  const server=splitHost(authority.slice(at+1),false);
  if(!server||(scheme==='file'&&server.port!==null))return {scheme};
  return {scheme,...server};
}

export function endpointGroup(field,list,exclude){
  const parts=list.split(labels);
  let accepts;
  if(field==='scheme'||field==='协议'){
    if(!parts.every(part=>schemes.has(part)))return null;
    const allowed=new Set(parts);
    accepts=entry=>allowed.has(entry.scheme);
  }else if(field==='port'||field==='端口'){
    const ranges=[];
    for(const text of parts){
      const cut=text.indexOf('-');
      const first=port(cut<0?text:text.slice(0,cut));
      const last=cut<0?first:port(text.slice(cut+1));
      if(first===null||last===null||first>last)return null;
      ranges.push({first,last});
    }
    accepts=entry=>entry.port!=null&&ranges.some(({first,last})=>entry.port>=first&&entry.port<=last);
  }else{
    const patterns=[];
    for(const part of parts){
      const wildcard=part.startsWith('*.');
      const pattern=splitHost(wildcard?part.slice(2):part,true);
      if(!pattern||wildcard&&pattern.ip)return null;
      patterns.push({...pattern,wildcard});
    }
    accepts=entry=>!!entry.host&&patterns.some(pattern=>
      (pattern.port===null||entry.port===pattern.port)&&
      (pattern.wildcard?!entry.ip&&entry.host.endsWith('.'+pattern.host):entry.host===pattern.host));
  }
  return item=>accepts(item.endpoint??=endpoint(item))!==exclude;
}
