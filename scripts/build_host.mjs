import {createHash} from 'node:crypto';
// 使用明确资源清单构建宿主，暂存成功后替换旧输出，拒绝混入电子书。
import {cp,mkdir,writeFile,rename,rm,readFile,readdir} from 'node:fs/promises';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
const root=new URL('../',import.meta.url),out=new URL('dist-host/',root),stage=new URL(`build/host-stage-${process.pid}/`,root),backup=new URL(`build/host-previous-${process.pid}/`,root);
await mkdir(stage,{recursive:true});
// 源文件按两个独立应用输出：shelf/（书架）与 reader/（阅读视图）互不嵌套，共享文件分别复制进各自目录。
const shared=['about.js','about.css','i18n.js'];
const platformDir=['platform.js','platform/browser.js','platform/native.js','platform/ai-transport.js'];
const readerView=['reader/index.html','reader/reader.css','reader/reader.js','reader/app-protocol.js','reader/caf.js','reader/caf.worker.js','ai/protocol.js','ai/service.js','ai/ui.js','ai/ai.css'];
const files=[...readerView,...shared,...platformDir,'index.html','shelf.js'];
const copies=[
 ...readerView.map(file=>[file.startsWith('ai/')?'reader/'+file:file,file]),
 ...[...shared,...platformDir].flatMap(file=>[['reader/'+file,file],['shelf/'+file,file]]),
 ['shelf/index.html','index.html'],['shelf/shelf.js','shelf.js'],
];
// 阅读视图移出 web/reader/ 一层后，其内部对共享文件的 '../' 引用要在输出中改为 './'；
// shelf/platform/* 与 reader 应用隔着两层，'../reader/x' 要改为 '../../reader/x'。
const REWRITES={
 'reader/index.html':[['href="../about.css"','href="about.css"'],['href="../ai/ai.css"','href="ai/ai.css"'],['src="../about.js"','src="about.js"']],
 'reader/reader.js':[["from '../ai/ui.js'","from './ai/ui.js'"],["from '../i18n.js'","from './i18n.js'"],["from '../platform.js'","from './platform.js'"]],
 'reader/caf.js':[["from '../ai/protocol.js'","from './ai/protocol.js'"]],
 'reader/caf.worker.js':[["from '../ai/protocol.js'","from './ai/protocol.js'"]],
 'reader/platform/browser.js':[["from '../reader/app-protocol.js'","from '../app-protocol.js'"]],
 'reader/platform/native.js':[["from '../reader/caf.js'","from '../caf.js'"],["from '../reader/app-protocol.js'","from '../app-protocol.js'"]],
 'shelf/platform/browser.js':[["from '../reader/app-protocol.js'","from '../../reader/app-protocol.js'"]],
 'shelf/platform/native.js':[["from '../reader/caf.js'","from '../../reader/caf.js'"],["from '../reader/app-protocol.js'","from '../../reader/app-protocol.js'"]],
};
async function copyFile(source,target,rules){
 await mkdir(new URL('./',target),{recursive:true});
 if(!rules?.length)return cp(source,target);
 let text=await readFile(source,'utf8');
 for(const [from,to] of rules){if(!text.includes(from))throw Error(`改写未命中：${from}（${source.pathname??source}）`);text=text.split(from).join(to);}
 await writeFile(target,text);
}
async function*walk(directory){for(const entry of await readdir(directory,{withFileTypes:true})){const path=new URL(entry.name+(entry.isDirectory()?'/':''),directory);if(entry.isDirectory()){if(entry.name!=='books'&&!entry.name.startsWith('.'))yield*walk(path);}else yield path;}}
try{
 // web/ 下每个运行时文件都必须在清单内，防止新增模块漏打包后运行时 404。
 const listed=new Set(files),webRoot=new URL('web/',root).href;
 for await(const path of walk(new URL('web/',root))){const relative=path.href.slice(webRoot.length);if(!listed.has(relative))throw Error(`构建清单缺少 web/${relative}`);}
 for(const [destination,file] of copies)await copyFile(new URL('web/'+file,root),new URL(destination,stage),REWRITES[destination]);
 await mkdir(new URL('shelf/books/',stage),{recursive:true});await writeFile(new URL('shelf/books/catalog.json',stage),'[]\n');
 await build({stdin:{contents:"export {invoke,convertFileSrc} from '@tauri-apps/api/core';",resolveDir:fileURLToPath(root)},bundle:true,format:'esm',platform:'browser',outfile:fileURLToPath(new URL('native-api.js',stage))});
 const metadata=JSON.parse(await readFile(new URL('package.json',root),'utf8'));
 const specification=JSON.parse(await readFile(new URL('spec/version.json',root),'utf8'));
 const appInfo=JSON.stringify({version:metadata.version,spec_version:specification.version,container:specification.container,capability:specification.capability,application_protocol:specification.application_protocol},null,2)+'\n';
 await writeFile(new URL('reader/app-info.json',stage),appInfo);await writeFile(new URL('shelf/app-info.json',stage),appInfo);
 const entries={};
 for(const [destination] of [...copies,['reader/app-info.json'],['shelf/app-info.json'],['shelf/books/catalog.json'],['native-api.js']].sort())entries[destination]=createHash('sha256').update(await readFile(new URL(destination,stage))).digest('hex');
 await writeFile(new URL('release.json',stage),JSON.stringify({schema_version:1,product:'cafd-reader',version:metadata.version,spec_version:specification.version,files:entries},null,2)+'\n');
 let previous=false;try{await rename(out,backup);previous=true;}catch(error){if(error.code!=='ENOENT')throw error;}
 try{await rename(stage,out);}catch(error){if(previous)await rename(backup,out);throw error;}
 if(previous)await rm(backup,{recursive:true});
 console.log('Host built: dist-host (explicit asset list, no document content)');
}finally{await rm(stage,{recursive:true,force:true});}
