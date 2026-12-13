import {commandExitLabel} from './command-outcome.js';

const same=(a,b)=>a.sequence===b.sequence&&a.revision===b.revision;

// Rows are in terminal order. Resolve a repeated command before checking
// capture availability so a newer unavailable run can never be skipped.
export function comparisonTarget(rows,selected,visible){
  if(!selected.length||selected.length>2)return {reason:'Select one repeated command or two retained commands.'};
  const wanted=rows.filter(row=>selected.some(record=>same(row,record)));
  if(wanted.length!==selected.length)return {reason:'The selected commands are no longer retained.'};
  const previous=wanted.length===1;
  if(previous){
    const row=wanted[0],{command,cwd}=row.record;
    if(!cwd?.trim())return {reason:'The working folder is unknown. Select two commands explicitly.'};
    const earlier=rows.slice(0,rows.indexOf(row)).findLast(({record})=>record.command===command&&record.cwd===cwd);
    if(!earlier)return {reason:'No earlier run of this exact command in the same folder is retained.'};
    wanted.unshift(earlier);
  }
  const records=wanted.map(row=>row.record);
  const hidden=records.find(record=>!visible(record));
  if(hidden)return {reason:'Command #'+hidden.sequence+' is hidden. Clear the filter to compare.'};
  const missing=records.find(record=>record.output.kind!=='text');
  if(missing)return {reason:'No text capture for #'+missing.sequence+
    (missing.output.kind==='byte_limit'?' (output limit).':' (screen operations).')};
  return {records,previous,label:previous?'Compare with previous run #'+records[0].sequence:
    'Compare #'+records[0].sequence+' with #'+records[1].sequence};
}

// Escape controls, including direction overrides, so shell-reported text
// cannot insert new headings or reorder the report.
const quoted=value=>JSON.stringify(value).replace(/[\p{Cf}\p{Cc}\u2028\u2029]/gu,
  char=>String.raw`\u{`+char.codePointAt(0).toString(16)+'}');

export function comparisonDetails(rows,records,receipt){
  const descriptions=[],outcomes=[];
  for(const record of records){
    const row=rows.find(row=>same(row,record));
    const exit='#'+record.sequence+' · '+commandExitLabel(record.exit);
    outcomes.push(exit);
    descriptions.push([
      exit+(row?.elapsed?' · observed '+row.elapsed:'')+(row?.restored?' · restored':''),
      'Command  '+quoted(record.command),
      'Folder   '+(record.cwd?.trim()?quoted(record.cwd):'unknown'),
      'Source   shell reported · '+quoted(record.execution_id),
      'Revision '+record.revision,
    ].join('\n'));
  }
  const title=outcomes.join(' → ');
  const body=descriptions.join('\n\n');
  const summary=receipt.summary+(receipt.complete?'':' · partial comparison');
  const report=['Aether · captured text comparison',body,summary,receipt.comparison].join('\n\n');
  return {title,body,report,summary};
}
