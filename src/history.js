import { adapterFor, decodeArgs } from './tools.js'

// 仅按调用 ID 回查 Harness 保存的参数。调用方不能把任意提示词作为命令发给模型。
async function locate(length, read, request, signal) {
  let input
  let context = ''
  const wantsContext = request.level === 'C'
  for (let end = length; end > 0; end -= 128) {
    const start = Math.max(0, end - 128)
    signal.throwIfAborted()
    const events = await read(start, end)
    for (let i = events.length - 1; i >= 0; i--) {
      const { type, data } = events[i]
      if (!input) {
        const root = type === 'tool/call' && data.callId === request.callId
        const child = (type === 'tool/ptc-dispatch-start' || type === 'tool/ptc-dispatch')
          && data.subCallId === request.callId
        if (!root && !child) continue
        const adapter = adapterFor(data.name)
        if (!adapter) return
        const { command, description } = adapter.read(decodeArgs(data.arguments))
        if (!command) return
        input = { toolName: data.name, command, description }
        if (!wantsContext) return { ...input, context }
      }
      if (type === 'user/message' && data.source?.kind === 'user') {
        context = data.content.filter(part => part.type === 'text').map(part => part.text).join('\n')
        return { ...input, context }
      }
    }
  }
  return input && { ...input, context }
}

export async function findCall(ctx, request, signal) {
  const live = ctx.sessions.get(request.sessionId)
  if (live) {
    const result = await locate(live.seq, (start, end) => live.readEvents(start, end), request, signal)
    return result && { ...result, route: request.route ?? live.requestHeader()?.config }
  }
  // 阅读归档会话时仅以只读方式打开，不启动新的智能体。
  const info = await ctx.sessionPersistence.stat(request.sessionId)
  if (!info?.eventCount) return
  const handle = await ctx.sessionPersistence.open(request.sessionId, 'read')
  try {
    let route = request.route
    const read = async (from, end) => (await handle.read(from, end - from, { signal })).events
    const result = await locate(info.eventCount, read, request, signal)
    if (!result) return
    for (let end = info.eventCount; !route && end > 0; end -= 128) {
      const events = await read(Math.max(0, end - 128), end)
      route = events.findLast(e => e.type === 'request/header')?.data.header.config
    }
    return { ...result, route }
  } finally {
    await handle[Symbol.asyncDispose]()
  }
}
