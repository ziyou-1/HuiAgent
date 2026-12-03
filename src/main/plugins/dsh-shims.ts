/**
 * Small compatibility modules written into each installed plugin's
 * node_modules. They cover the DSH/Cordis surface used by tool and
 * system-prompt plugins; they are not a full DSH runtime.
 */
export const DSH_TOOLS_SHIM = String.raw`
const SCHEMA_TYPES = new Set(['string', 'number', 'integer', 'boolean', 'null', 'array', 'object'])

export class ToolArgsError extends Error {
  constructor(message, code = 'INVALID_ARGS') {
    super(message)
    this.name = 'ToolArgsError'
    this.code = code
  }
}

export class ToolOutputError extends Error {
  constructor(message, code = 'INVALID_OUTPUT') {
    super(message)
    this.name = 'ToolOutputError'
    this.code = code
  }
}

export class JsonSchemaError extends Error {
  constructor(message) {
    super(message)
    this.name = 'JsonSchemaError'
  }
}

export class ToolNotFoundError extends Error {
  constructor(message) {
    super(message)
    this.name = 'ToolNotFoundError'
  }
}

export class CodeRunFailedError extends Error {
  constructor(message) {
    super(message)
    this.name = 'CodeRunFailedError'
  }
}

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function convertNode(node) {
  if (!isObject(node)) return {}
  if (Array.isArray(node.oneOf)) {
    return { oneOf: node.oneOf.map((item) => convertNode(item)) }
  }
  const type = typeof node.type === 'string' ? node.type : 'string'
  if (type === 'json') return {}
  if (type === 'array') {
    const out = { type: 'array' }
    if (node.items !== undefined) out.items = convertNode(node.items)
    if (node.description) out.description = node.description
    return out
  }
  if (type === 'object') {
    const properties = {}
    const required = []
    if (isObject(node.properties)) {
      for (const [key, value] of Object.entries(node.properties)) {
        properties[key] = convertNode(value)
        if (isObject(value) && value.required === true) required.push(key)
      }
    }
    if (Array.isArray(node.required)) {
      for (const key of node.required) {
        if (typeof key === 'string' && !required.includes(key)) required.push(key)
      }
    }
    const out = {
      type: 'object',
      properties,
      additionalProperties: node.additionalProperties === false ? false : true
    }
    if (required.length > 0) out.required = required
    if (node.description) out.description = node.description
    return out
  }
  const out = { type: SCHEMA_TYPES.has(type) ? type : 'string' }
  if (node.description) out.description = node.description
  if (Array.isArray(node.enum)) out.enum = node.enum
  if (Object.prototype.hasOwnProperty.call(node, 'const')) out.const = node.const
  if (Object.prototype.hasOwnProperty.call(node, 'default')) out.default = node.default
  for (const key of ['minimum', 'maximum', 'minLength', 'maxLength', 'pattern', 'format']) {
    if (node[key] !== undefined) out[key] = node[key]
  }
  return out
}

export function parameterSchemaSpecToJsonSchema(spec) {
  if (!isObject(spec)) {
    return { type: 'object', properties: {}, additionalProperties: true }
  }
  if (SCHEMA_TYPES.has(spec.type) || Array.isArray(spec.oneOf)) {
    return convertNode(spec)
  }
  const properties = {}
  const required = []
  for (const [key, value] of Object.entries(spec)) {
    properties[key] = convertNode(value)
    if (isObject(value) && value.required === true) required.push(key)
  }
  const out = { type: 'object', properties, additionalProperties: true }
  if (required.length > 0) out.required = required
  return out
}

export function valueSchemaSpecToJsonSchema(spec) {
  return convertNode(spec)
}

export function defineTool(options) {
  if (!options || typeof options.name !== 'string' || typeof options.execute !== 'function') {
    throw new TypeError('defineTool() requires name and execute')
  }
  const definition = { ...options }
  const parameters = parameterSchemaSpecToJsonSchema(options.parameters)
  definition.parameters = parameters
  if (options.output) {
    definition.output = {
      ...options.output,
      schema: valueSchemaSpecToJsonSchema(options.output.schema)
    }
  }
  const execute = options.execute
  definition.execute = async (args, execution) => {
    const violations = validateArgs(parameters, args)
    if (violations.length > 0) throw new ToolArgsError(violations.join('; '))
    const value = await execute(args, execution)
    if (definition.output && definition.output.schema !== undefined) {
      const outputViolations = validateArgs(definition.output.schema, value)
      if (outputViolations.length > 0) {
        throw new ToolOutputError(outputViolations.join('; '))
      }
    }
    return value
  }
  return definition
}

function checkValue(schema, value, path, errors) {
  if (!isObject(schema)) return
  if (Array.isArray(schema.oneOf)) {
    const matched = schema.oneOf.some((item) => {
      const nested = []
      checkValue(item, value, path, nested)
      return nested.length === 0
    })
    if (!matched) errors.push(path + ' 不匹配任何 oneOf 分支')
    return
  }
  const type = schema.type
  if (type === 'object') {
    if (!isObject(value)) {
      errors.push(path + ' 必须是对象')
      return
    }
    const properties = isObject(schema.properties) ? schema.properties : {}
    const required = Array.isArray(schema.required) ? schema.required : []
    for (const key of required) {
      if (!Object.prototype.hasOwnProperty.call(value, key)) errors.push(path + '.' + key + ' 是必填项')
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (!Object.prototype.hasOwnProperty.call(properties, key)) {
          errors.push(path + '.' + key + ' 不允许出现')
        }
      }
    }
    for (const [key, child] of Object.entries(properties)) {
      if (Object.prototype.hasOwnProperty.call(value, key)) {
        checkValue(child, value[key], path + '.' + key, errors)
      }
    }
    return
  }
  if (type === 'array') {
    if (!Array.isArray(value)) {
      errors.push(path + ' 必须是数组')
      return
    }
    if (schema.items) {
      value.forEach((item, index) => checkValue(schema.items, item, path + '[' + index + ']', errors))
    }
    return
  }
  if (type === 'null' && value !== null) errors.push(path + ' 必须是 null')
  if (type === 'string' && typeof value !== 'string') errors.push(path + ' 必须是字符串')
  if (type === 'boolean' && typeof value !== 'boolean') errors.push(path + ' 必须是布尔值')
  if (type === 'integer' && !Number.isInteger(value)) errors.push(path + ' 必须是整数')
  if (type === 'number' && typeof value !== 'number') errors.push(path + ' 必须是数字')
  if (Array.isArray(schema.enum) && !schema.enum.some((item) => Object.is(item, value))) {
    errors.push(path + ' 不在枚举值中')
  }
  if (Object.prototype.hasOwnProperty.call(schema, 'const') && !Object.is(schema.const, value)) {
    errors.push(path + ' 必须等于常量值')
  }
}

export function validateArgs(schema, value) {
  const errors = []
  checkValue(schema, value, '$', errors)
  return errors
}

export function validateJsonSchemaValue(schema, value) {
  return validateArgs(schema, value)
}

export function assertSupportedJsonSchema(schema) {
  return schema
}

export function assertObjectJsonSchema(schema) {
  return schema
}

export function jsonSchemaToTs() {
  return 'unknown'
}

export function jsonSchemaToPy() {
  return 'Any'
}

export function renderToolsSdk() {
  return ''
}

export function renderToolsSdkPy() {
  return ''
}

export function defineContentToolFixture(options) {
  return options
}

export class ToolRegistry {
  constructor(ctx, name = 'tools') {
    this.ctx = ctx
    this.name = name
    this.definitions = new Map()
  }
  register(definition) {
    this.definitions.set(definition.name, definition)
    return () => this.definitions.delete(definition.name)
  }
  get(name) {
    return this.definitions.get(name)
  }
  schemas() {
    return [...this.definitions.values()]
  }
}

export const RUN_CODE_NAME = 'run_code'
export const TOOL_ABORTED = 'ABORTED'
export const TOOL_ABORTED_BEFORE_DISPATCH = 'ABORTED_BEFORE_DISPATCH'
export const TOOL_REGISTRY_SCHEDULER = Symbol('huiagent.tool.registry')

export default {
  ToolArgsError,
  ToolOutputError,
  JsonSchemaError,
  ToolNotFoundError,
  CodeRunFailedError,
  ToolRegistry,
  defineTool,
  parameterSchemaSpecToJsonSchema,
  valueSchemaSpecToJsonSchema,
  validateArgs,
  validateJsonSchemaValue,
  assertSupportedJsonSchema,
  assertObjectJsonSchema,
  jsonSchemaToTs,
  jsonSchemaToPy,
  renderToolsSdk,
  renderToolsSdkPy,
  defineContentToolFixture,
  RUN_CODE_NAME,
  TOOL_ABORTED,
  TOOL_ABORTED_BEFORE_DISPATCH,
  TOOL_REGISTRY_SCHEDULER
}
`

export const CORDIS_SHIM = String.raw`
export class Service {
  constructor(ctx, name) {
    this.ctx = ctx
    this.name = name || this.constructor.name || 'service'
  }
  get(key) {
    return this.ctx && typeof this.ctx.get === 'function' ? this.ctx.get(key) : undefined
  }
}

export class Context {}
export class Fiber {}
export class Logger {}
export class Schema {}

export default { Service, Context, Fiber, Logger, Schema }
`

const DSH_TOOLS_EXPORTS = [
  'ToolArgsError',
  'ToolOutputError',
  'JsonSchemaError',
  'ToolNotFoundError',
  'CodeRunFailedError',
  'ToolRegistry',
  'defineTool',
  'parameterSchemaSpecToJsonSchema',
  'valueSchemaSpecToJsonSchema',
  'validateArgs',
  'validateJsonSchemaValue',
  'assertSupportedJsonSchema',
  'assertObjectJsonSchema',
  'jsonSchemaToTs',
  'jsonSchemaToPy',
  'renderToolsSdk',
  'renderToolsSdkPy',
  'defineContentToolFixture',
  'RUN_CODE_NAME',
  'TOOL_ABORTED',
  'TOOL_ABORTED_BEFORE_DISPATCH',
  'TOOL_REGISTRY_SCHEDULER'
] as const

const CORDIS_EXPORTS = ['Service', 'Context', 'Fiber', 'Logger', 'Schema'] as const

function toCommonJs(source: string, names: readonly string[]): string {
  const body = source
    .replace(/^export class /gm, 'class ')
    .replace(/^export function /gm, 'function ')
    .replace(/^export const /gm, 'const ')
    .replace(/\n\s*export default \{[\s\S]*?\n\}\s*$/, '\n')
  return `${body.trimEnd()}\n\nmodule.exports = { ${names.join(', ')} }\nmodule.exports.default = module.exports\n`
}

export const DSH_TOOLS_CJS_SHIM = toCommonJs(DSH_TOOLS_SHIM, DSH_TOOLS_EXPORTS)
export const CORDIS_CJS_SHIM = toCommonJs(CORDIS_SHIM, CORDIS_EXPORTS)

export const DSH_TOOLS_SHIM_PACKAGE = JSON.stringify(
  {
    name: '@deepseek-ai/dsh-tools',
    version: '0.0.0-huiagent-shim',
    private: true,
    type: 'module',
    main: './index.cjs',
    exports: {
      '.': {
        import: './index.js',
        require: './index.cjs'
      }
    }
  },
  null,
  2
)

export const CORDIS_SHIM_PACKAGE = JSON.stringify(
  {
    name: '@deepseek-ai/cordis',
    version: '0.0.0-huiagent-shim',
    private: true,
    type: 'module',
    main: './index.cjs',
    exports: {
      '.': {
        import: './index.js',
        require: './index.cjs'
      }
    }
  },
  null,
  2
)
