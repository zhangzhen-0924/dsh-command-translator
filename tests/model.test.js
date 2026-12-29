import assert from 'node:assert/strict'
import test from 'node:test'
import { createExplainer } from '../src/model.js'

const request = {
  sessionId: 's1', callId: 'c1', level: 'A', toolName: 'pwsh',
  command: 'Get-Content app.ini', description: 'Read configuration',
  context: '排查配置是否生效', provider: 'example', model: 'small',
}
const stop = { type: 'finish', reason: { kind: 'stop' } }
const delta = text => ({ type: 'text-delta', index: 1, text })
const answer = [delta('读取应用配置'), stop]

test('绑定 Harness 已有模型，采用最低支持的推理档，不带工具和会话历史', async () => {
  let sent
  const explain = createExplainer({
    async prepareCall(route, signal, configure) {
      const model = { reasoning: { efforts: [{ id: 'low' }, { id: 'high' }] } }
      return {
        config: configure(route, model),
        stream(options) {
          assert.equal(options.signal, signal)
          sent = options
          return [
            { type: 'reasoning-delta', index: 0, text: '不可见' },
            delta('读取'),
            { type: 'block-end', index: 1, block: { type: 'text', text: '读取应用配置' } },
            stop,
          ]
        },
      }
    },
  })
  assert.equal(await explain(request), '读取应用配置')
  assert.equal(sent.provider, request.provider)
  assert.equal(sent.model, request.model)
  assert.equal(sent.reasoningEffort, 'low')
  assert.equal(sent.purpose, 'command-explanation')
  assert.equal(sent.tools, undefined)
  assert.equal(sent.messages.length, 1)
  assert.equal(sent.messages[0].role, 'user')
  assert.doesNotMatch(JSON.stringify(sent.messages), /排查配置/)
})

test('只给 C 发送相关任务，输入和回答均脱敏，缓存按级别、会话、模型和任务隔离', async () => {
  const sent = []
  const secret = 'sk-1234567890abcdefghijklmn'
  const explain = createExplainer({
    stream(options) {
      sent.push(options)
      return [delta('检查令牌 ' + secret), stop]
    },
  })
  const input = { ...request, command: 'echo ' + secret, description: secret, context: '测试连通性 ' + secret }
  for (const level of ['A', 'B', 'C']) {
    assert.ok(!(await explain({ ...input, level })).includes(secret))
  }
  assert.ok(!JSON.stringify(sent).includes(secret))
  assert.doesNotMatch(JSON.stringify(sent.slice(0, 2)), /测试连通性/)
  assert.match(JSON.stringify(sent[2].messages), /测试连通性/)
  assert.match(sent[2].system, /推断/)
  await explain({ ...input, callId: 'c2', context: '无关' })
  assert.equal(sent.length, 3)
  await explain({ ...input, level: 'C', context: '新任务' })
  await explain({ ...input, sessionId: 's2' })
  await explain({ ...input, model: 'large' })
  await explain({ ...input, provider: 'other' })
  assert.equal(sent.length, 7)
})

test('B 只传命令并返回一句操作，C 选择用途句，缺少上下文时不消耗额度', async () => {
  const sent = []
  const explain = createExplainer({
    stream(options) {
      sent.push(JSON.parse(options.messages[0].content[0].text))
      return [delta('操作说明：读取配置。为了确认部署环境。无需额外操作。'), stop]
    },
  })
  assert.equal(await explain({ ...request, level: 'B' }), '读取配置。')
  assert.deepEqual(sent[0], { tool: 'pwsh', command: request.command })
  assert.equal(await explain({ ...request, level: 'C' }), '确认部署环境。')
  assert.equal(await explain({ ...request, level: 'C', context: ' ' }), '任务信息不足，暂时无法判断目的。')
  assert.equal(sent.length, 2)
})

test('实测的复合目的句仅留下决策短语，保留独立句和必要的否定条件', async () => {
  for (const [raw, expected] of [
    ['为确定优先排查的两项失败检查，便于排定修复顺序。', '排定修复顺序。'],
    ['为核对日志中的错误行数，确定优先排查的问题。', '确定优先排查的问题。'],
    ['执行目的：判断本次构建是否可以上线。', '判断本次构建是否可以上线。'],
    ['核对失败总数，避免遗漏异常。', '核对失败总数，避免遗漏异常。'],
    ['为了避免误删，先核对范围。', '避免误删，先核对范围。'],
  ]) {
    const explain = createExplainer({ stream: () => [delta(raw), stop] })
    assert.equal(await explain({ ...request, level: 'C' }), expected)
  }
})

test('只接受完整成功的中文文本，异常不泄漏请求，不缓存失败', async () => {
  const bad = [
    [delta('未完成')],
    [delta('不完整'), { type: 'finish', reason: { kind: 'max-tokens' } }],
    [delta('无效'), { type: 'finish', reason: { kind: 'error', failure: { message: 'secret' } } }],
    [delta('无效'), { type: 'tool-call-delta' }, stop],
    [delta('未完成'), stop, delta('迟到')],
    [delta('过长摘要'.repeat(30)), stop],
    [stop],
  ]
  let attempts = 0
  const explain = createExplainer({
    stream() {
      if (!attempts++) throw new Error('secret')
      return bad.shift() ?? answer
    },
  })
  const failed = bad.length + 1
  for (let i = 0; i < failed; i++) {
    await assert.rejects(explain(request), { message: '未能生成解释，请检查模型设置或稍后重试' })
  }
  assert.equal(await explain(request), '读取应用配置')
})

test('并发调用合并，取消单个订阅不影响其他卡片，最多同时发送两条', async () => {
  const gate = Promise.withResolvers()
  const calls = []
  const explain = createExplainer({
    async *stream({ signal }) {
      calls.push(signal)
      await gate.promise
      yield* answer
    },
  })
  const controller = new AbortController()
  const first = explain({ ...request, signal: controller.signal })
  const same = explain(request)
  const second = explain({ ...request, level: 'B' })
  const third = explain({ ...request, level: 'C' })
  controller.abort()
  await assert.rejects(first, /已取消/)
  assert.equal(calls.length, 2)
  assert.equal(calls[0].aborted, false)
  gate.resolve()
  assert.deepEqual(await Promise.all([same, second, third]), Array(3).fill('读取应用配置'))
  assert.equal(calls.length, 3)
})

test('取消和超时均中止底层请求，忽略迟到响应，允许重新请求', async () => {
  const gate = Promise.withResolvers()
  const calls = []
  const explain = createExplainer({
    async *stream({ signal }) {
      calls.push(signal)
      if (calls.length <= 2) {
        await gate.promise
        yield delta('不应缓存')
        yield stop
      } else yield* answer
    },
  }, { timeoutMs: 50 })
  const controller = new AbortController()
  const pending = explain({ ...request, signal: controller.signal })
  controller.abort()
  await assert.rejects(pending, /已取消/)
  await assert.rejects(explain(request), /超时/)
  assert.ok(calls.every(signal => signal.aborted))
  gate.resolve()
  assert.equal(await explain(request), '读取应用配置')
  assert.equal(await explain(request), '读取应用配置')
  assert.equal(calls.length, 3)
})

test('空模型或过长命令不会触发调用', async () => {
  let called = false
  const explain = createExplainer({ stream() { called = true } })
  await assert.rejects(explain({ ...request, model: '' }), /缺少/)
  await assert.rejects(explain({ ...request, command: 'a'.repeat(12000) + '; Remove-Item x' }), /过长/)
  assert.equal(called, false)
})

test('排队和缓存都有上限，取消队中任务不会再发送', async () => {
  const gate = Promise.withResolvers()
  let count = 0
  const explain = createExplainer({
    async *stream() {
      count++
      await gate.promise
      yield* answer
    },
  })
  const controller = new AbortController()
  const jobs = Array.from({ length: 16 }, (_, i) => explain({
    ...request, command: 'dir ' + i, signal: i === 15 ? controller.signal : undefined,
  }))
  await assert.rejects(explain(request), /较多/)
  controller.abort()
  await assert.rejects(jobs.pop(), /已取消/)
  gate.resolve()
  await Promise.all(jobs)
  assert.equal(count, 15)
  for (let i = 15; i <= 128; i++) await explain({ ...request, command: 'dir ' + i })
  await explain({ ...request, command: 'dir 128' })
  assert.equal(count, 129)
  await explain({ ...request, command: 'dir 0' })
  assert.equal(count, 130)
})
