import test from 'node:test'
import assert from 'node:assert/strict'
import { toolNames, registerTool, viewData } from '../src/tools.js'
import { findCall } from '../src/history.js'

const raw = JSON.stringify({ command: 'git status', description: '检查本地修改' })
const call = { type: 'tool/call', data: { name: 'pwsh', callId: '1', arguments: raw } }
const child = { type: 'tool/ptc-dispatch-start', data: {
  name: 'bash', subCallId: '2', arguments: JSON.parse(raw),
} }
const user = (kind, text) => ({ type: 'user/message', data: {
  source: { kind }, content: [{ type: 'text', text }, { type: 'image', url: 'omit' }],
} })
const route = { provider: 'fake', model: 'test' }
const request = { sessionId: 'test1', callId: '1', level: 'C', route: null }
const signal = new AbortController().signal

function fixture(events) {
  const session = {
    seq: events.length, requestHeader: () => ({ config: route }),
    readEvents: async (from, end) => events.slice(from, end),
  }
  return { sessions: { get: () => session } }
}

test('注册表保留扩展入口，不接管未支持的工具', () => {
  assert.deepEqual(toolNames(), ['pwsh', 'bash'])
  assert.throws(() => registerTool('bash', {}))
  assert.throws(() => registerTool('custom', { read: () => '' }))
})

test('准备阶段仅观察描述，执行时从完整参数解析', () => {
  const data = viewData('pwsh', 'preparing', { args: { text(key) {
    assert.equal(key, 'description')
    return '读取中'
  } } })
  assert.equal(data.status, 'preparing')
  assert.equal(data.command, '')
  assert.equal(data.description, '读取中')
  const active = viewData('pwsh', 'start', { argsRaw: raw })
  assert.equal(active.status, 'running')
  assert.match(active.analysis.summary, /Git/)
})

test('展示结果时保留原文，区分失败、停止、后台、普通回执', () => {
  function result(text, extra = {}) {
    return viewData('bash', 'result', {
      call: { argsRaw: raw }, content: [{ type: 'text', text }], ...extra,
    })
  }
  const failed = result('fault\n[exit code: 1]')
  assert.equal(failed.status, 'error')
  assert.equal(failed.exitCode, 1)
  assert.equal(failed.output, 'fault\n[exit code: 1]')
  assert.equal(result('[exit code: null]').status, 'error')
  assert.equal(result('[killed by signal: SIGTERM]').status, 'error')
  assert.equal(result('ok\n[exit code: 0]').status, 'success')
  assert.equal(result('ok', { isError: true }).status, 'error')
  assert.equal(result('ok', { error: { code: 'interrupted' } }).status, 'stopped')
  assert.equal(result('ok', { call: { argsRaw: '{"command":"sleep 5","run_in_background":true}' } }).status, 'background')
  assert.equal(result('[still running after 20ms; moved to background job 50]').status, 'background')
  assert.equal(result('part').status, 'done')
})

test('仅合并 PowerShell 的两条已知初始化提示，保留其他错误和未经修改的原文', () => {
  const notice = 'InvalidOperation: Cannot create type. Only core types are supported in this language mode.'
  function read({ tool = 'pwsh', command = 'Get-Date', count = 2, extra = [], code = 0 } = {}) {
    const text = ['ok', '[stderr]', ...Array(count).fill(notice), ...extra, '[exit code: ' + code + ']'].join('\r\n')
    const result = viewData(tool, 'result', {
      call: { argsRaw: JSON.stringify({ command }) }, content: [{ type: 'text', text }],
    })
    assert.equal(result.output, text)
    return result.cleanOutput
  }
  assert.equal(read(), 'ok\n[exit code: 0]')
  assert.equal(read({ extra: ['缺少文件'] }), 'ok\n[stderr]\n缺少文件\n[exit code: 0]')
  for (const options of [{ tool: 'bash' }, { command: '[Type]::new()' }, { count: 1 }, { count: 3 }, { code: 1 }]) {
    assert.equal(read(options), null)
  }
})

test('只使用调用前的直接用户文字，忽略合成上下文、后续消息及图片', async () => {
  const ctx = fixture([user('user', '检查代码'), user('context', '内部配置'), call, child,
    ...Array(130).fill(user('user', '下一轮'))])
  const info = await findCall(ctx, request, signal)
  assert.equal(info.context, '检查代码')
  assert.equal(info.command, 'git status')
  assert.deepEqual(info.route, route)
  assert.equal((await findCall(ctx, { ...request, callId: '2' }, signal)).toolName, 'bash')
  assert.equal((await findCall(ctx, { ...request, level: 'B' }, signal)).context, '')
  assert.equal(await findCall(ctx, { ...request, callId: 'absent' }, signal), undefined)
  assert.equal(await findCall(fixture([{ ...call, data: { ...call.data, name: 'edit' } }]), request, signal), undefined)
})

test('离线历史使用只读句柄并确保关闭，不激活智能体', async () => {
  const events = [{ type: 'request/header', data: { header: { config: route } } }, call]
  let disposed = false
  const ctx = { sessions: { get: () => undefined }, sessionPersistence: {
    stat: async () => ({ eventCount: events.length }),
    open: async (id, mode) => {
      assert.equal(mode, 'read')
      assert.equal(id, 'test1')
      return {
        read: async (from, count) => ({ events: events.slice(from, from + count) }),
        async [Symbol.asyncDispose]() { disposed = true },
      }
    },
  } }
  assert.deepEqual((await findCall(ctx, request, signal)).route, route)
  assert.ok(disposed)
})
