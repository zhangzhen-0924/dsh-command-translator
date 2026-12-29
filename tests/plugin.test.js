import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import Translator from '../lib/index.js'
import { TYPERT } from '../lib/typert.host.js'

const require = createRequire(import.meta.url)
const signal = new AbortController().signal

test('构建后的 Host 仅通过会话与调用编号读取 Bash，按需发送上下文，拒绝未注册模型', async () => {
  const requests = []
  const records = [
    { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '检查构建' }] } },
    { type: 'tool/ptc-dispatch-start', data: {
      name: 'bash', subCallId: 'sub', arguments: { description: 'Build image', command: 'docker compose build api' },
    } },
  ]
  const session = {
    seq: records.length, readEvents: async () => records,
    requestHeader: () => ({ config: { provider: 'fake', model: 'primary' } }),
  }
  const ctx = {
    sessions: { get: id => id === 's1' && session },
    llm: {
      listProviders: () => [{ id: 'fake' }],
      listModels: async () => [{ id: 'primary' }, { id: 'fast' }],
      stream(options) {
        requests.push(options)
        return [{ type: 'text-delta', index: 0, text: '构建服务镜像' }, { type: 'finish', reason: { kind: 'stop' } }]
      },
    },
  }
  const host = Object.create(Translator.prototype)
  host.ctx = ctx
  const { createExplainer } = await import('../src/model.js')
  host.generate = createExplainer(ctx.llm)
  const [list, explain] = TYPERT.invocations
  assert.equal(list.method, 'models')
  const routes = await host.models(signal)
  assert.equal(routes.length, 2)
  const request = { sessionId: 's1', callId: 'sub', level: 'B', route: routes[1] }
  const schema = explain.input({ strict: true }).create()
  assert.equal(schema.safeParse({ request }).success, true)
  assert.equal(schema.safeParse({ request: { ...request, command: 'new prompt' } }).success, false)
  assert.equal((await host.explain(request, signal)).text, '构建服务镜像')
  assert.equal(requests[0].model, 'fast')
  assert.doesNotMatch(JSON.stringify(requests[0]), /检查构建/)
  assert.equal((await host.explain({ ...request, level: 'C', route: null }, signal)).error, '')
  assert.equal(requests[1].model, 'primary')
  assert.match(JSON.stringify(requests[1]), /检查构建/)
  assert.ok((await host.explain({ ...request, route: { provider: 'fake', model: 'absent' } }, signal)).error)
  assert.equal(requests.length, 2)
  host.generate = async () => { throw new Error('模型响应超时，请稍后重试') }
  assert.match((await host.explain(request, signal)).error, /超时/)
  host.generate = async () => { throw new Error('private provider error') }
  assert.doesNotMatch((await host.explain(request, signal)).error, /private|超时/)
})

test('客户端包注册两个原位视图，切换设置后只用本地说明，卸载后释放挂载点', async t => {
  const { window } = new JSDOM('<!doctype html><div id="root"></div>', { url: 'https://localhost/' })
  globalThis.window = window
  globalThis.document = window.document
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  t.after(() => window.close())
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(document.querySelector('#root'))
  const entries = new Map()
  const cleanup = []
  const requests = []
  let client
  window.__ModuleLoader__ = { load: ({ factory, id }) => {
    assert.equal(id, TYPERT.package)
    client = factory(require)
  } }
  await import('../lib/client.js')
  const ctx = {
    effect: callback => cleanup.push(callback()),
    slots: {
      inject: (_, register) => register(),
      register({ key, priority }, component) {
        if (key === 'bash') assert.ok(priority < 0)
        entries.set(key, component)
      },
    },
    inject(_, register) {
      register(ctx)
      return { dispose: () => entries.clear() }
    },
    remote: {
      async $mount(info) {
        assert.deepEqual(info.descriptors.map(d => d.id), TYPERT.invocations.map(d => d.id))
        return () => {}
      },
      commandTranslator: {
        models: async () => ({ ok: true, value: [{ provider: 'p', model: 'small' }] }),
        explain: async request => {
          requests.push(request)
          return { ok: true, value: { text: '检查代码修改情况' } }
        },
      },
    },
  }
  const dispose = await client.apply(ctx)
  assert.deepEqual([...entries.keys()], [TYPERT.package, 'pwsh', 'bash'])
  const show = async (name, props) => act(async () => root.render(React.createElement(entries.get(name), props)))
  await show(TYPERT.package)
  const select = document.querySelector('select')
  await act(async () => {
    select.selectedIndex = 1
    select.dispatchEvent(new window.Event('change', { bubbles: true }))
  })
  const props = {
    phase: 'start', toolName: 'bash', sessionId: 's', callId: 'a',
    block: { argsRaw: '{"command":"git status"}' },
    useDisclosure: () => ({ expanded: true, toggle: () => {} }),
  }
  await show('bash', props)
  assert.deepEqual(requests, [])
  await act(async () => [...document.querySelectorAll('button')].find(el => el.textContent === '模型补充').click())
  assert.deepEqual(requests, [{ sessionId: 's', callId: 'a', level: 'B', route: { provider: 'p', model: 'small' } }])
  await show(TYPERT.package)
  await act(async () => document.querySelectorAll('input')[1].click())
  await show('bash', { ...props, callId: 'b' })
  assert.equal(requests.length, 1)
  assert.match(document.body.textContent, /Git 工作区/)
  await act(async () => root.unmount())
  await dispose()
  cleanup.reverse().forEach(fn => fn())
  assert.equal(document.querySelector('style'), null)
  assert.equal(entries.size, 0)
})
