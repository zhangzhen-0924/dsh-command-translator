import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { service } from './remote.js'
import { findCall } from './history.js'
import { createExplainer, TIMEOUT } from './model.js'

export default class Translator extends TypertRemoteService {
  static inject = ['typert', 'sessions', 'sessionPersistence', 'llm']

  constructor(ctx) {
    super(ctx, service)
    this.generate = createExplainer(ctx.llm)
  }

  @Remote
  async models(signal) {
    const llm = this.ctx.llm
    const result = await Promise.allSettled(llm.listProviders().map(async ({ id }) => {
      const models = await llm.listModels(id)
      return models.map(model => ({ provider: id, model: model.id }))
    }))
    signal.throwIfAborted()
    return result.flatMap(item => item.status === 'fulfilled' ? item.value : [])
  }

  @Remote({ resources: { session: request => request.sessionId } })
  async explain(request, signal) {
    try {
      const input = await findCall(this.ctx, request, signal)
      if (!input) return { error: '未找到完整的工具调用，请稍后重试', text: '' }
      const { provider, model } = input.route ?? {}
      if (!provider || !model) return { error: '请在插件设置中选择可用模型', text: '' }
      // 固定模型必须来自 Harness 的目录，不接受客户端传来的端点或凭据。
      if (request.route && !(await this.ctx.llm.listModels(provider)).some(item => item.id === model)) {
        return { error: '所选模型已不可用，请重新选择', text: '' }
      }
      const text = await this.generate({
        sessionId: request.sessionId, callId: request.callId, level: request.level,
        toolName: input.toolName, command: input.command, description: input.description,
        context: input.context, provider, model, signal,
      })
      return { text, error: '' }
    } catch (error) {
      signal.throwIfAborted()
      if (error?.message === TIMEOUT) return { error: TIMEOUT, text: '' }
      return { error: '暂时无法生成解释，请检查模型或稍后重试', text: '' }
    }
  }
}
