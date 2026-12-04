// Builds a static preview using the same TSX sources and pinned browser distributions.
const fs=require('node:fs'),path=require('node:path');
const ts=require(process.env.TYPESCRIPT_MODULE||'typescript');
const base=path.resolve(__dirname,'..'),dest=path.join(base,'dist');
fs.mkdirSync(dest,{recursive:true});
fs.cpSync(path.join(base,'apps/web/public'),dest,{recursive:true});
const aliases={'react':'React','react-dom/client':'ReactDOM','maplibre-gl':'maplibregl','@turf/turf':'turf','dexie':'Dexie'};
const names={'react':['useEffect','useState','useMemo','useRef','useSyncExternalStore'],'react-dom/client':['createRoot'],'@turf/turf':['area','length','booleanPointInPolygon','intersect','kinks','lineIntersect']};
const imports={'zod':'/tools/offline/zod/index.js','zustand/vanilla':'/tools/offline/zustand.js'};
for(const [pkg,global] of Object.entries(aliases)){
 const target='/vendor/'+global+'-module.js';imports[pkg]=target;
 fs.writeFileSync(dest+target,'const mod=globalThis.'+global+'; export default mod;'+(names[pkg]||[]).map(k=>'export const '+k+'=mod.'+k+';').join('\n'));
}
function compile(dir){
 for(const e of fs.readdirSync(path.join(base,dir),{withFileTypes:true})){
  const relative=path.join(dir,e.name);
  if(e.isDirectory()){compile(relative);continue}
  if(!/\.tsx?$/.test(e.name)||e.name.endsWith('.d.ts'))continue;
  const file=path.join(base,relative);
  const result=ts.transpileModule(fs.readFileSync(file,'utf8'),{fileName:file,reportDiagnostics:true,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React,useDefineForClassFields:false}});
  if(result.diagnostics?.length)throw Error(ts.formatDiagnosticsWithColorAndContext(result.diagnostics,{getCurrentDirectory:()=>base,getCanonicalFileName:f=>f,getNewLine:()=>'\n'}));
  const js=result.outputText.replace(/^import ['"].*\.css['"];?$/gm,'').replace(/(from ["'])(\.{1,2}\/[^"']+)(["'])/g,(_,a,p,b)=>a+p+(path.extname(p)?'':'.js')+b);
  const out=path.join(dest,relative.replace(/\.tsx?$/,'.js'));fs.mkdirSync(path.dirname(out),{recursive:true});fs.writeFileSync(out,js);
 }
}
for(const dir of ['apps/web/src','packages','tools/offline'])compile(dir);
fs.copyFileSync(path.join(base,'apps/web/src/style.css'),path.join(dest,'style.css'));
const scripts=['react','react-dom','maplibre','dexie','turf'].map(f=>'<script src="/vendor/'+f+'.js"></script>').join('');
const html=fs.readFileSync(path.join(base,'apps/web/index.html'),'utf8').replace('</head>','<link rel="stylesheet" href="/style.css"></head>').replace('<script type="module" src="/src/main.tsx"></script>',scripts+'<script type="importmap">'+JSON.stringify({imports})+'</script><script type="module" src="/apps/web/src/main.js"></script>');
fs.writeFileSync(path.join(dest,'offline.html'),html);
if(!fs.existsSync(path.join(dest,'index.html')))fs.writeFileSync(path.join(dest,'index.html'),html);
console.log('Built local static editor in dist/offline.html');
// A file-openable copy for development hosts that cannot bind a local HTTP port.
const modules=[];
function bundle(dir){
 for(const entry of fs.readdirSync(path.join(base,dir),{withFileTypes:true})){
  const key=path.posix.join(dir,entry.name);
  if(entry.isDirectory()){bundle(key);continue}
  if(!/\.tsx?$/.test(key))continue;
  const source=fs.readFileSync(path.join(base,key),'utf8');
  let js=ts.transpileModule(source,{fileName:key,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.React,esModuleInterop:true,useDefineForClassFields:false}}).outputText;
  if(key.endsWith('/map.ts'))js=js.replaceAll("'/geography/land.json'","window.atlasLand").replaceAll("'/geography/lakes.json'","window.atlasLakes");
  modules.push(JSON.stringify(key.replace(/\.tsx?$/,''))+':function(module,exports,require){\n'+js+'\n}');
 }
}
for(const dir of ['packages','apps/web/src','tools/offline'])bundle(dir);
const loader=`const factories={${modules.join(',\n')}};
const cache={};
const external={'react':window.React,'react-dom/client':window.ReactDOM,'maplibre-gl':window.maplibregl,'dexie':window.Dexie,'@turf/turf':window.turf};
const aliased={'zustand/vanilla':'tools/offline/zustand','zod':'tools/offline/zod/index'};
function load(id,parent=''){
 if(id.endsWith('.css'))return {};
 if(external[id])return external[id];
 if(aliased[id])id=aliased[id];
 if(id.startsWith('.')){const parts=parent.split('/');parts.pop();for(const item of id.split('/')){if(item==='..')parts.pop();else if(item!=='.')parts.push(item)}id=parts.join('/')}
 id=id.replace(/\\.js$/,'');
 if(!factories[id])throw Error('Missing module '+id);
 if(cache[id])return cache[id].exports;
 const mod=cache[id]={exports:{}};factories[id](mod,mod.exports,p=>load(p,id));return mod.exports;
}
load('apps/web/src/main');`;
const tag=js=>'<script>'+js.replace(/<\/script/gi,'<\\/script')+'</script>';
const region='/terrain/singapore-johor-gshhg/';
const bundledTerrain=Object.fromEntries(['manifest.json','data.geojson'].map(name=>[region+name,fs.readFileSync(dest+region+name,'utf8')]));
const data='window.atlasLand='+fs.readFileSync(dest+'/geography/land.json','utf8')+';window.atlasLakes='+fs.readFileSync(dest+'/geography/lakes.json','utf8')+
 ';window.atlasTerrainAssets='+JSON.stringify(bundledTerrain)+';window.atlasJapanScenario='+fs.readFileSync(dest+'/scenarios/japan-1941-12-08.scenario.json','utf8')+';';
const noticeFiles=[...fs.readdirSync(base+'/licenses').filter(name=>name.endsWith('.txt')).map(name=>base+'/licenses/'+name),
 ...['LICENSE.TXT','COPYINGv3','COPYING.LESSERv3'].map(name=>dest+region+name)];
const notices=noticeFiles.map(file=>path.basename(file)+'\n'+fs.readFileSync(file,'utf8')).join('\n\n');
fs.cpSync(base+'/licenses',dest+'/licenses',{recursive:true});
const inline=fs.readFileSync(base+'/apps/web/index.html','utf8')
 .replace('</body>',()=>'<script type="text/plain" id="licenses">'+notices.replace(/<\/script/gi,'<\\/script')+'</script></body>')
 .replace('<link rel="stylesheet" href="/vendor/maplibre.css">',()=>'<style>'+fs.readFileSync(dest+'/vendor/maplibre.css','utf8')+fs.readFileSync(dest+'/style.css','utf8')+'</style>')
 .replace('<script type="module" src="/src/main.tsx"></script>',()=>['react','react-dom','maplibre','dexie','turf'].map(f=>tag(fs.readFileSync(dest+'/vendor/'+f+'.js','utf8'))).join('\n')+tag(data)+tag(loader));
fs.writeFileSync(dest+'/Pacific-Atlas.html',inline);
console.log('Built standalone Pacific-Atlas.html');
