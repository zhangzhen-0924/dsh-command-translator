import { build } from 'esbuild'
import { readFile, writeFile } from 'node:fs/promises'

const { name } = JSON.parse(await readFile('package.json', 'utf8'))
await build({
  entryPoints: { index: 'src/host.js', 'typert.host': 'src/typert.js' },
  bundle: true, platform: 'node', format: 'esm', outdir: 'lib',
  // 桌面 Host 通过共享包提供协议服务。将校验库随包分发，安装时无需二次拉取。
  external: ['@deepseek-ai/dsh-typert-protocol'], splitting: true, chunkNames: 'shared',
  target: 'node22', loader: { '.js': 'ts' },
})
await build({
  entryPoints: ['src/client.jsx'], outfile: 'lib/client.js',
  bundle: true, platform: 'browser', format: 'cjs', target: 'es2022',
  external: ['react', 'zod'], loader: { '.css': 'text' },
  banner: { js: 'window.__ModuleLoader__.load({id:' + JSON.stringify(name) + ',factory:require=>{const module={exports:{}};const exports=module.exports;' },
  footer: { js: 'return module.exports}});' },
})

const notices = await Promise.all(['zod', '@deepseek-ai/dsh-typert-protocol'].map(async pkg => {
  const license = await readFile('node_modules/' + pkg + '/LICENSE', 'utf8')
  return pkg + '\n\n' + license.trim()
}))
await writeFile('lib/THIRD-PARTY.txt', notices.join('\n\n').replaceAll('\r\n', '\n') + '\n', 'utf8')
