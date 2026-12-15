import { readFile, writeFile } from 'node:fs/promises';
const root = new URL('../', import.meta.url);
const html = await readFile(new URL('web/pane.html', root), 'utf8');
const css = await readFile(new URL('web/style.css', root), 'utf8');
let result = html.replace('<link rel="stylesheet" href="/style.css">', '<style>' + css + '</style>');
for(const match of Array.from(result.matchAll(/<script src="\/([a-z-]+\.js)"><\/script>/g))){
  const script=await readFile(new URL('web/'+match[1],root),'utf8');
  result=result.replace(match[0],'<script>'+script.replaceAll('</script','<\\/script')+'</script>');
}
result=result.replace('</head>','<script>window.REVIEW_DEMO = true;</script></head>');
await writeFile(new URL('界面预览.html', root), result);
