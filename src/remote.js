import { z } from 'zod'
import { createTypertRemoteInfo } from '@deepseek-ai/dsh-typert-protocol/remote-info'

export const packageName = 'dsh-command-translator'
export const service = 'commandTranslator'

const identifier = z.string().min(1).max(512)
const route = z.strictObject({ provider: identifier, model: identifier })
const request = z.strictObject({
  sessionId: identifier, callId: identifier, level: z.enum(['A', 'B', 'C']), route: route.nullable(),
})

function codec(name, schema) {
  return {
    mode: 'strict', typeSymbol: packageName + '#' + name,
    create: () => schema, jsonSchema: z.toJSONSchema(schema),
  }
}

function endpoint(name, output, input) {
  const parameters = []
  if (input) {
    const value = codec(name + 'Input', input)
    parameters.push({ name: 'request', source: 'json', codec: value, strictCodec: value })
  }
  return {
    service, invocation: { kind: 'direct' }, parameters,
    cancellation: { parameter: 'signal' }, result: codec(name + 'Result', output),
    sourceLocation: { file: 'src/host.js', line: 1, column: 1 },
  }
}

export const remote = createTypertRemoteInfo({
  package: packageName,
  methods: {
    'commandTranslator/models': endpoint('models', z.array(route)),
    'commandTranslator/explain': endpoint('explain', z.strictObject({
      text: z.string(), error: z.string(),
    }), request),
  },
}, z)
