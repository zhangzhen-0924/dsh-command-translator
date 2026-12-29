import { packageName, remote } from './remote.js'

export const TYPERT = {
  package: packageName, face: 'host', schemas: [],
  get invocations() { return remote.descriptors },
  model: { services: [], events: [], objects: [] },
}
