import { readFile, writeFile } from 'node:fs/promises';

const root=new URL('../dist/',import.meta.url);
const read=name=>readFile(new URL(name,root),'utf8');
const moduleUrls=new Map();
// Inline the four buildless ES modules in dependency order. Unresolved local imports fail the build.
for (const name of ['intent-model.mjs','engine.mjs','snapshot.mjs','app.mjs']) {
  const js=(await read(name)).replace(/(from\s+)(['"])\.\/([^'"]+\.mjs)\2/g,(_,prefix,quote,dependency)=>{
    if (!moduleUrls.has(dependency)) throw Error('未找到模块 '+dependency);
    return prefix+quote+moduleUrls.get(dependency)+quote;
  });
  moduleUrls.set(name,'data:text/javascript;base64,'+Buffer.from(js).toString('base64'));
}
const json=JSON.stringify(JSON.parse(await read('data/snapshot.json'))).replaceAll('<','\\u003c');
const stylesheet=await read('style.css');
const html=(await read('index.html'))
  .replace('<link rel="stylesheet" href="./style.css">',()=>'<style>\n'+stylesheet+'\n</style>')
  .replace('<script type="module" src="./app.mjs"></script>',()=>`<script id="embedded-snapshot" type="application/json">${json}</script>\n<script type="module" src="${moduleUrls.get('app.mjs')}"></script>`);
if (!html.includes('id="embedded-snapshot"') || html.includes('href="./style.css"')) throw Error('网页入口与打包配置不匹配');
await writeFile(new URL('../澄川选股研究台.html',import.meta.url),html,'utf8');
console.log('已生成 澄川选股研究台.html');
