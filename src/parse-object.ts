import { containsNonAscii, isJsonObject, joinPointer } from './json-pointer.js';
import { walkSchemaNodes } from './complexity.js';
import type {
  ExtractedSchema,
  JsonObject,
  NormalizedToolChoice,
  ParsedArtifact,
  RequestContext,
} from './types.js';

const STRONG_REQUEST_CONFIG_KEYS = new Set([
  'model',
  'response_format',
  'output_config',
  'thinking',
  'tool_choice',
  'tool_config',
  'toolConfig',
  'response_mime_type',
  'response_schema',
  'responseMimeType',
  'responseSchema',
  'generation_config',
  'generationConfig',
  'reasoning',
  'reasoning_effort',
]);

const SCHEMA_INDICATOR_KEYS = new Set([
  '$schema',
  'type',
  'properties',
  'patternProperties',
  'items',
  'prefixItems',
  'anyOf',
  'oneOf',
  'allOf',
  'if',
  '$defs',
  'definitions',
  'enum',
  'const',
  '$ref',
]);

function extractBaseName(virtualName: string): string {
  const trimmed = virtualName.replaceAll('\\', '/').replace(/\/+$/, '');
  if (/^[A-Za-z]:$/.test(trimmed)) {
    return '';
  }
  const lastSlash = trimmed.lastIndexOf('/');
  return lastSlash === -1 ? trimmed : trimmed.slice(lastSlash + 1);
}

function isMcpToolEntry(entry: unknown): entry is JsonObject {
  return (
    isJsonObject(entry) &&
    typeof entry.name === 'string' &&
    isJsonObject(entry.inputSchema)
  );
}

function detectMcpToolsList(
  obj: JsonObject,
): { tools: JsonObject[]; basePointer: string } | null {
  const hasRequestMarkers =
    'model' in obj ||
    'provider' in obj ||
    'messages' in obj ||
    'text' in obj ||
    'thinking' in obj ||
    'reasoning' in obj ||
    'reasoning_effort' in obj ||
    'response_format' in obj ||
    'output_config' in obj ||
    'tool_choice' in obj ||
    'tool_config' in obj ||
    'toolConfig' in obj ||
    'generation_config' in obj ||
    'generationConfig' in obj ||
    'response_mime_type' in obj ||
    'response_schema' in obj ||
    'responseMimeType' in obj ||
    'responseSchema' in obj;

  if (hasRequestMarkers) {
    return null;
  }

  if (Array.isArray(obj.tools) && obj.tools.length > 0 && obj.tools.every(isMcpToolEntry)) {
    return { tools: obj.tools, basePointer: '/tools' };
  }

  if (
    isJsonObject(obj.result) &&
    Array.isArray(obj.result.tools) &&
    obj.result.tools.length > 0 &&
    obj.result.tools.every(isMcpToolEntry)
  ) {
    return { tools: obj.result.tools, basePointer: '/result/tools' };
  }

  return null;
}

function isProviderRequestConfig(obj: JsonObject): boolean {
  if (typeof obj.$schema === 'string') {
    return false;
  }
  // Exclude standard package/tsconfig manifests from being misclassified
  if ('compilerOptions' in obj && !('model' in obj) && !('response_format' in obj)) {
    return false;
  }
  if ('devDependencies' in obj || 'dependencies' in obj || 'scripts' in obj) {
    if (!('model' in obj) && !('response_format' in obj) && !('output_config' in obj)) {
      return false;
    }
  }

  for (const key of Object.keys(obj)) {
    if (STRONG_REQUEST_CONFIG_KEYS.has(key)) {
      return true;
    }
  }

  if (isJsonObject(obj.text) && isJsonObject(obj.text.format)) {
    return true;
  }

  if (
    Array.isArray(obj.messages) &&
    obj.messages.length > 0 &&
    obj.messages.every((m) => isJsonObject(m) && typeof m.role === 'string')
  ) {
    return true;
  }

  if (
    typeof obj.provider === 'string' &&
    ('tools' in obj || 'input' in obj || 'system' in obj || 'temperature' in obj)
  ) {
    return true;
  }

  if (Array.isArray(obj.tools) && obj.tools.length > 0) {
    const first = obj.tools[0];
    if (
      isJsonObject(first) &&
      ('input_schema' in first ||
        'function' in first ||
        'function_declarations' in first ||
        'functionDeclarations' in first ||
        first.type === 'function' ||
        first.type === 'google_search' ||
        first.type === 'url_context' ||
        first.type === 'code_execution' ||
        first.type === 'file_search')
    ) {
      return true;
    }
  }

  return false;
}

function isStandaloneJsonSchema(obj: JsonObject, virtualName = ''): boolean {
  if ('compilerOptions' in obj || 'devDependencies' in obj || 'scripts' in obj) {
    return false;
  }
  if (typeof obj.$schema === 'string') {
    return true;
  }
  let matchCount = 0;
  for (const key of Object.keys(obj)) {
    if (SCHEMA_INDICATOR_KEYS.has(key)) {
      matchCount += 1;
    }
  }
  if (matchCount === 0) {
    return virtualName.toLowerCase().endsWith('.schema.json');
  }
  if (
    typeof obj.type === 'string' &&
    ['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'].includes(obj.type)
  ) {
    return true;
  }
  if (Array.isArray(obj.type) && obj.type.length > 0) {
    return true;
  }
  return (
    isJsonObject(obj.properties) ||
    isJsonObject(obj.patternProperties) ||
    isJsonObject(obj.items) ||
    Array.isArray(obj.items) ||
    Array.isArray(obj.prefixItems) ||
    Array.isArray(obj.anyOf) ||
    Array.isArray(obj.oneOf) ||
    Array.isArray(obj.allOf) ||
    isJsonObject(obj.if) ||
    isJsonObject(obj.$defs) ||
    isJsonObject(obj.definitions) ||
    Array.isArray(obj.enum) ||
    'const' in obj ||
    typeof obj.$ref === 'string'
  );
}

function normalizeToolChoice(value: unknown): NormalizedToolChoice | undefined {
  if (typeof value === 'string') {
    const lower = value.toLowerCase();
    if (lower === 'auto') return 'auto';
    if (lower === 'none') return 'none';
    if (lower === 'any') return 'any';
    if (lower === 'required') return 'required';
    return 'other';
  }
  if (isJsonObject(value)) {
    if (typeof value.type === 'string') {
      const lower = value.type.toLowerCase();
      if (lower === 'auto') return 'auto';
      if (lower === 'none') return 'none';
      if (lower === 'any') return 'any';
      if (lower === 'required') return 'required';
      if (lower === 'tool' || lower === 'function' || lower === 'allowed_tools') return 'tool';
    }
    if (typeof value.name === 'string') {
      return 'tool';
    }
    return 'other';
  }
  return undefined;
}

function findNonAsciiInSchemas(
  schemas: readonly ExtractedSchema[],
  extraNames: readonly { text: string; pointer: string }[],
): { pointer: string; sample: string } | undefined {
  for (const item of extraNames) {
    if (containsNonAscii(item.text)) {
      return { pointer: item.pointer, sample: item.text };
    }
  }

  for (const extracted of schemas) {
    let found: { pointer: string; sample: string } | undefined;
    walkSchemaNodes(extracted.schema, extracted.pointerPrefix, ({ node, pointer }) => {
      if (found) {
        return;
      }
      if (isJsonObject(node.properties)) {
        for (const propKey of Object.keys(node.properties)) {
          if (containsNonAscii(propKey)) {
            found = { pointer: joinPointer(pointer, 'properties', propKey), sample: propKey };
            return;
          }
        }
      }
      if (Array.isArray(node.enum)) {
        node.enum.forEach((val, idx) => {
          if (!found && typeof val === 'string' && containsNonAscii(val)) {
            found = { pointer: joinPointer(pointer, 'enum', idx), sample: val };
          }
        });
      }
      if (!found && typeof node.const === 'string' && containsNonAscii(node.const)) {
        found = { pointer: joinPointer(pointer, 'const'), sample: node.const };
      }
      if (!found && typeof node.pattern === 'string' && containsNonAscii(node.pattern)) {
        found = { pointer: joinPointer(pointer, 'pattern'), sample: node.pattern };
      }
    });
    if (found) {
      return found;
    }
  }

  return undefined;
}

function parseProviderRequest(obj: JsonObject, virtualName: string): ParsedArtifact {
  const schemas: ExtractedSchema[] = [];
  const toolTypes = new Set<string>();
  const extraNames: { text: string; pointer: string }[] = [];

  let hasStructuredOutput = false;
  let structuredOutputPointer: string | undefined;
  let hasOutputConfig = false;
  let outputConfigPointer: string | undefined;
  let hasTextFormat = false;
  let textFormatPointer: string | undefined;
  let hasResponseFormat = false;
  let responseFormatPointer: string | undefined;
  let hasBareSchemaResponseFormat = false;
  let hasOpenAiJsonSchemaResponseFormat = false;
  let hasInvalidInteractionsResponseFormat = false;
  let invalidInteractionsResponseFormatPointer: string | undefined;
  let hasLegacyResponseMimeType = false;
  let legacyResponseMimeTypePointer: string | undefined;
  let hasLegacyResponseSchema = false;
  let legacyResponseSchemaPointer: string | undefined;
  let hasLegacyImageConfig = false;
  let legacyImageConfigPointer: string | undefined;

  const inspectResponseFormatEntry = (rf: JsonObject, basePtr: string, label: string): void => {
    if (
      rf.type === 'json_schema' &&
      isJsonObject(rf.json_schema) &&
      isJsonObject(rf.json_schema.schema)
    ) {
      hasStructuredOutput = true;
      structuredOutputPointer = structuredOutputPointer ?? `${basePtr}/json_schema/schema`;
      hasOpenAiJsonSchemaResponseFormat = true;
      const schemaName = typeof rf.json_schema.name === 'string' ? rf.json_schema.name : label;
      schemas.push({
        name: schemaName,
        pointerPrefix: `${basePtr}/json_schema/schema`,
        schema: rf.json_schema.schema,
        role: 'structured-output',
        ...(typeof rf.json_schema.strict === 'boolean' ? { strict: rf.json_schema.strict } : {}),
      });
    } else if (
      rf.type === 'text' &&
      rf.mime_type === 'application/json' &&
      isJsonObject(rf.schema)
    ) {
      hasStructuredOutput = true;
      structuredOutputPointer = structuredOutputPointer ?? `${basePtr}/schema`;
      schemas.push({
        name: label,
        pointerPrefix: `${basePtr}/schema`,
        schema: rf.schema,
        role: 'structured-output',
      });
    } else if (isJsonObject(rf.schema)) {
      hasStructuredOutput = true;
      structuredOutputPointer = structuredOutputPointer ?? `${basePtr}/schema`;
      hasInvalidInteractionsResponseFormat = true;
      invalidInteractionsResponseFormatPointer =
        invalidInteractionsResponseFormatPointer ?? basePtr;
      schemas.push({
        name: label,
        pointerPrefix: `${basePtr}/schema`,
        schema: rf.schema,
        role: 'structured-output',
      });
    } else if (rf.type === 'object' || isJsonObject(rf.properties)) {
      hasStructuredOutput = true;
      structuredOutputPointer = structuredOutputPointer ?? basePtr;
      hasBareSchemaResponseFormat = true;
      schemas.push({
        name: label,
        pointerPrefix: basePtr,
        schema: rf,
        role: 'structured-output',
      });
    }
  };

  // 1. response_format (OpenAI Chat / Gemini Interactions object or polymorphic array / Legacy bare schema)
  if (isJsonObject(obj.response_format)) {
    hasResponseFormat = true;
    responseFormatPointer = '/response_format';
    inspectResponseFormatEntry(obj.response_format, '/response_format', 'response_format');
  } else if (Array.isArray(obj.response_format)) {
    hasResponseFormat = true;
    responseFormatPointer = '/response_format';
    obj.response_format.forEach((entry, idx) => {
      if (isJsonObject(entry)) {
        inspectResponseFormatEntry(
          entry,
          joinPointer('/response_format', idx),
          `response_format[${idx}]`,
        );
      }
    });
  }

  // 2. OpenAI Responses API text.format
  if (isJsonObject(obj.text) && isJsonObject(obj.text.format)) {
    const tf = obj.text.format;
    hasTextFormat = true;
    textFormatPointer = '/text/format';
    if (tf.type === 'json_schema' && isJsonObject(tf.schema)) {
      hasStructuredOutput = true;
      structuredOutputPointer = structuredOutputPointer ?? '/text/format/schema';
      schemas.push({
        name: typeof tf.name === 'string' ? tf.name : 'text.format',
        pointerPrefix: '/text/format/schema',
        schema: tf.schema,
        role: 'structured-output',
        ...(typeof tf.strict === 'boolean' ? { strict: tf.strict } : {}),
      });
    }
  }

  // 3. Anthropic output_config.format
  if (isJsonObject(obj.output_config)) {
    hasOutputConfig = true;
    outputConfigPointer = '/output_config';
    const format = obj.output_config.format;
    if (isJsonObject(format)) {
      if (isJsonObject(format.schema)) {
        hasStructuredOutput = true;
        structuredOutputPointer = structuredOutputPointer ?? '/output_config/format/schema';
        schemas.push({
          name: 'output_config',
          pointerPrefix: '/output_config/format/schema',
          schema: format.schema,
          role: 'structured-output',
        });
      } else if (isJsonObject(format.json_schema)) {
        const js = format.json_schema;
        if (isJsonObject(js.schema)) {
          hasStructuredOutput = true;
          structuredOutputPointer =
            structuredOutputPointer ?? '/output_config/format/json_schema/schema';
          schemas.push({
            name: typeof js.name === 'string' ? js.name : 'output_config',
            pointerPrefix: '/output_config/format/json_schema/schema',
            schema: js.schema,
            role: 'structured-output',
          });
        } else {
          hasStructuredOutput = true;
          structuredOutputPointer = structuredOutputPointer ?? '/output_config/format/json_schema';
          schemas.push({
            name: 'output_config',
            pointerPrefix: '/output_config/format/json_schema',
            schema: js,
            role: 'structured-output',
          });
        }
      }
    }
  }

  // 4. Legacy Gemini response_mime_type / response_schema / image_config (top-level or generation_config/generationConfig)
  for (const mimeKey of ['response_mime_type', 'responseMimeType'] as const) {
    if (typeof obj[mimeKey] === 'string' && !hasLegacyResponseMimeType) {
      hasLegacyResponseMimeType = true;
      legacyResponseMimeTypePointer = joinPointer('', mimeKey);
    }
  }
  for (const schemaKey of ['response_schema', 'responseSchema'] as const) {
    const topSchema = obj[schemaKey];
    if (isJsonObject(topSchema)) {
      hasLegacyResponseSchema = true;
      legacyResponseSchemaPointer = legacyResponseSchemaPointer ?? joinPointer('', schemaKey);
      hasStructuredOutput = true;
      structuredOutputPointer = structuredOutputPointer ?? joinPointer('', schemaKey);
      schemas.push({
        name: schemaKey,
        pointerPrefix: joinPointer('', schemaKey),
        schema: topSchema,
        role: 'structured-output',
      });
    }
  }

  for (const [cfgKey, mimeKey, schemaKey, imageKey] of [
    ['generation_config', 'response_mime_type', 'response_schema', 'image_config'],
    ['generationConfig', 'responseMimeType', 'responseSchema', 'imageConfig'],
  ] as const) {
    const cfg = obj[cfgKey];
    if (isJsonObject(cfg)) {
      if (typeof cfg[mimeKey] === 'string' && !hasLegacyResponseMimeType) {
        hasLegacyResponseMimeType = true;
        legacyResponseMimeTypePointer = joinPointer('', cfgKey, mimeKey);
      }
      const nestedSchema = cfg[schemaKey];
      if (isJsonObject(nestedSchema)) {
        hasLegacyResponseSchema = true;
        legacyResponseSchemaPointer =
          legacyResponseSchemaPointer ?? joinPointer('', cfgKey, schemaKey);
        hasStructuredOutput = true;
        structuredOutputPointer =
          structuredOutputPointer ?? joinPointer('', cfgKey, schemaKey);
        schemas.push({
          name: schemaKey,
          pointerPrefix: joinPointer('', cfgKey, schemaKey),
          schema: nestedSchema,
          role: 'structured-output',
        });
      }
      if (isJsonObject(cfg[imageKey]) && !hasLegacyImageConfig) {
        hasLegacyImageConfig = true;
        legacyImageConfigPointer = joinPointer('', cfgKey, imageKey);
      }
    }
  }

  // 5. Tools extraction across OpenAI / Anthropic / Gemini / MCP shapes
  let toolCount = 0;
  if (Array.isArray(obj.tools)) {
    toolCount = obj.tools.length;
    obj.tools.forEach((rawTool, idx) => {
      if (!isJsonObject(rawTool)) {
        return;
      }

      if (typeof rawTool.type === 'string') {
        toolTypes.add(rawTool.type);
      }
      if (typeof rawTool.name === 'string') {
        extraNames.push({ text: rawTool.name, pointer: joinPointer('', 'tools', idx, 'name') });
      }

      // OpenAI Chat tool: { type: "function", function: { name, parameters, strict } }
      if (isJsonObject(rawTool.function)) {
        toolTypes.add('function');
        const fn = rawTool.function;
        const fnName = typeof fn.name === 'string' ? fn.name : `tool_${idx}`;
        if (typeof fn.name === 'string') {
          extraNames.push({
            text: fn.name,
            pointer: joinPointer('', 'tools', idx, 'function', 'name'),
          });
        }
        if (isJsonObject(fn.parameters)) {
          const toolStrict =
            typeof fn.strict === 'boolean'
              ? fn.strict
              : typeof rawTool.strict === 'boolean'
                ? rawTool.strict
                : undefined;
          schemas.push({
            name: fnName,
            pointerPrefix: joinPointer('', 'tools', idx, 'function', 'parameters'),
            schema: fn.parameters,
            role: 'tool-input',
            ...(toolStrict !== undefined ? { strict: toolStrict } : {}),
          });
        }
      }

      // OpenAI Responses tool: { type: "function", name, parameters, strict }
      if (isJsonObject(rawTool.parameters)) {
        toolTypes.add('function');
        const toolName = typeof rawTool.name === 'string' ? rawTool.name : `tool_${idx}`;
        schemas.push({
          name: toolName,
          pointerPrefix: joinPointer('', 'tools', idx, 'parameters'),
          schema: rawTool.parameters,
          role: 'tool-input',
          ...(typeof rawTool.strict === 'boolean' ? { strict: rawTool.strict } : {}),
        });
      }

      // Anthropic tool: { name, input_schema, strict }
      if (isJsonObject(rawTool.input_schema)) {
        toolTypes.add('function');
        const toolName = typeof rawTool.name === 'string' ? rawTool.name : `tool_${idx}`;
        schemas.push({
          name: toolName,
          pointerPrefix: joinPointer('', 'tools', idx, 'input_schema'),
          schema: rawTool.input_schema,
          role: 'tool-input',
          ...(typeof rawTool.strict === 'boolean' ? { strict: rawTool.strict } : {}),
        });
      }

      // MCP-style tool inside request: { name, inputSchema, outputSchema? }
      if (isJsonObject(rawTool.inputSchema)) {
        toolTypes.add('function');
        const toolName = typeof rawTool.name === 'string' ? rawTool.name : `tool_${idx}`;
        schemas.push({
          name: toolName,
          pointerPrefix: joinPointer('', 'tools', idx, 'inputSchema'),
          schema: rawTool.inputSchema,
          role: 'tool-input',
          ...(typeof rawTool.strict === 'boolean' ? { strict: rawTool.strict } : {}),
        });
      }
      if (isJsonObject(rawTool.outputSchema)) {
        const toolName = typeof rawTool.name === 'string' ? rawTool.name : `tool_${idx}`;
        schemas.push({
          name: `${toolName}:output`,
          pointerPrefix: joinPointer('', 'tools', idx, 'outputSchema'),
          schema: rawTool.outputSchema,
          role: 'tool-output',
          ...(typeof rawTool.strict === 'boolean' ? { strict: rawTool.strict } : {}),
        });
      }

      // Gemini function_declarations / functionDeclarations
      for (const declListKey of ['function_declarations', 'functionDeclarations'] as const) {
        const declList = rawTool[declListKey];
        if (!Array.isArray(declList)) {
          continue;
        }
        toolTypes.add('function');
        declList.forEach((decl, declIdx) => {
          if (!isJsonObject(decl)) {
            return;
          }
          const declName =
            typeof decl.name === 'string' ? decl.name : `function_${idx}_${declIdx}`;
          if (typeof decl.name === 'string') {
            extraNames.push({
              text: decl.name,
              pointer: joinPointer('', 'tools', idx, declListKey, declIdx, 'name'),
            });
          }
          if (isJsonObject(decl.parameters_json_schema)) {
            schemas.push({
              name: declName,
              pointerPrefix: joinPointer(
                '',
                'tools',
                idx,
                declListKey,
                declIdx,
                'parameters_json_schema',
              ),
              schema: decl.parameters_json_schema,
              role: 'tool-input',
            });
          } else if (isJsonObject(decl.parametersJsonSchema)) {
            schemas.push({
              name: declName,
              pointerPrefix: joinPointer(
                '',
                'tools',
                idx,
                declListKey,
                declIdx,
                'parametersJsonSchema',
              ),
              schema: decl.parametersJsonSchema,
              role: 'tool-input',
            });
          } else if (isJsonObject(decl.parameters)) {
            schemas.push({
              name: declName,
              pointerPrefix: joinPointer(
                '',
                'tools',
                idx,
                declListKey,
                declIdx,
                'parameters',
              ),
              schema: decl.parameters,
              role: 'tool-input',
            });
          }
        });
      }
    });
  }

  // 6. Thinking / Reasoning / Tool choice / Temperature
  let hasThinking = false;
  let thinkingPointer: string | undefined;
  if (obj.thinking === true) {
    hasThinking = true;
    thinkingPointer = '/thinking';
  } else if (isJsonObject(obj.thinking)) {
    const tType = typeof obj.thinking.type === 'string' ? obj.thinking.type.toLowerCase() : '';
    const budget = typeof obj.thinking.budget_tokens === 'number' ? obj.thinking.budget_tokens : 0;
    if (tType === 'enabled' || tType === 'adaptive' || (tType !== 'disabled' && budget > 0)) {
      hasThinking = true;
      thinkingPointer = '/thinking';
    }
  } else if (
    isJsonObject(obj.generation_config) &&
    isJsonObject(obj.generation_config.thinking_config)
  ) {
    hasThinking = true;
    thinkingPointer = '/generation_config/thinking_config';
  } else if (
    isJsonObject(obj.generationConfig) &&
    isJsonObject(obj.generationConfig.thinkingConfig)
  ) {
    hasThinking = true;
    thinkingPointer = '/generationConfig/thinkingConfig';
  }

  let toolChoiceKind: NormalizedToolChoice | undefined;
  let toolChoicePointer: string | undefined;
  if ('tool_choice' in obj && obj.tool_choice !== undefined) {
    toolChoiceKind = normalizeToolChoice(obj.tool_choice);
    toolChoicePointer = '/tool_choice';
  } else if (
    isJsonObject(obj.tool_config) &&
    isJsonObject(obj.tool_config.function_calling_config) &&
    typeof obj.tool_config.function_calling_config.mode === 'string'
  ) {
    toolChoiceKind = normalizeToolChoice(obj.tool_config.function_calling_config.mode);
    toolChoicePointer = '/tool_config/function_calling_config/mode';
  } else if (
    isJsonObject(obj.toolConfig) &&
    isJsonObject(obj.toolConfig.functionCallingConfig) &&
    typeof obj.toolConfig.functionCallingConfig.mode === 'string'
  ) {
    toolChoiceKind = normalizeToolChoice(obj.toolConfig.functionCallingConfig.mode);
    toolChoicePointer = '/toolConfig/functionCallingConfig/mode';
  }

  const hasReasoningObject = isJsonObject(obj.reasoning);
  const hasReasoningEffort = typeof obj.reasoning_effort === 'string';
  const hasTemperature = typeof obj.temperature === 'number';

  const nonAscii = findNonAsciiInSchemas(schemas, extraNames);

  const requestContext: RequestContext = {
    ...(typeof obj.provider === 'string' ? { provider: obj.provider } : {}),
    ...(typeof obj.model === 'string' ? { model: obj.model, modelPointer: '/model' } : {}),
    hasTools: toolCount > 0,
    toolCount,
    toolTypes: [...toolTypes],
    ...(toolChoiceKind !== undefined ? { toolChoiceKind } : {}),
    ...(toolChoicePointer !== undefined ? { toolChoicePointer } : {}),
    hasThinking,
    ...(thinkingPointer !== undefined ? { thinkingPointer } : {}),
    hasReasoningObject,
    ...(hasReasoningObject ? { reasoningObjectPointer: '/reasoning' } : {}),
    hasReasoningEffort,
    ...(hasReasoningEffort ? { reasoningEffortPointer: '/reasoning_effort' } : {}),
    hasTemperature,
    ...(typeof obj.temperature === 'number'
      ? { temperatureValue: obj.temperature, temperaturePointer: '/temperature' }
      : {}),
    hasStructuredOutput,
    ...(structuredOutputPointer !== undefined ? { structuredOutputPointer } : {}),
    hasOutputConfig,
    ...(outputConfigPointer !== undefined ? { outputConfigPointer } : {}),
    hasTextFormat,
    ...(textFormatPointer !== undefined ? { textFormatPointer } : {}),
    hasResponseFormat,
    ...(responseFormatPointer !== undefined ? { responseFormatPointer } : {}),
    hasBareSchemaResponseFormat,
    hasOpenAiJsonSchemaResponseFormat,
    hasInvalidInteractionsResponseFormat,
    ...(invalidInteractionsResponseFormatPointer !== undefined
      ? { invalidInteractionsResponseFormatPointer }
      : {}),
    hasLegacyResponseMimeType,
    ...(legacyResponseMimeTypePointer !== undefined ? { legacyResponseMimeTypePointer } : {}),
    hasLegacyResponseSchema,
    ...(legacyResponseSchemaPointer !== undefined ? { legacyResponseSchemaPointer } : {}),
    hasLegacyImageConfig,
    ...(legacyImageConfigPointer !== undefined ? { legacyImageConfigPointer } : {}),
    ...(nonAscii !== undefined
      ? { nonAsciiPointer: nonAscii.pointer, nonAsciiSample: nonAscii.sample }
      : {}),
  };

  return {
    filePath: virtualName,
    kind: 'provider-request',
    raw: obj,
    schemas,
    requestContext,
  };
}

/**
 * Pure, browser-safe parser that detects and extracts standalone JSON Schemas,
 * MCP `tools/list` manifests, or provider request configs from an already-parsed
 * JSON value with zero `node:*` dependencies.
 */
export function parseArtifactObject(
  parsed: unknown,
  virtualName = '<memory>',
): ParsedArtifact | null {
  if (!isJsonObject(parsed)) {
    return null;
  }

  // 1. Check MCP tools/list manifest
  const mcp = detectMcpToolsList(parsed);
  if (mcp) {
    const schemas: ExtractedSchema[] = [];
    const extraNames: { text: string; pointer: string }[] = [];

    mcp.tools.forEach((tool, idx) => {
      const name = typeof tool.name === 'string' ? tool.name : `tool_${idx}`;
      extraNames.push({ text: name, pointer: joinPointer(mcp.basePointer, idx, 'name') });
      if (isJsonObject(tool.inputSchema)) {
        schemas.push({
          name,
          pointerPrefix: joinPointer(mcp.basePointer, idx, 'inputSchema'),
          schema: tool.inputSchema,
          role: 'tool-input',
          ...(typeof tool.strict === 'boolean' ? { strict: tool.strict } : {}),
        });
      }
      if (isJsonObject(tool.outputSchema)) {
        schemas.push({
          name: `${name}:output`,
          pointerPrefix: joinPointer(mcp.basePointer, idx, 'outputSchema'),
          schema: tool.outputSchema,
          role: 'tool-output',
          ...(typeof tool.strict === 'boolean' ? { strict: tool.strict } : {}),
        });
      }
    });

    const nonAscii = findNonAsciiInSchemas(schemas, extraNames);

    return {
      filePath: virtualName,
      kind: 'mcp-tools-list',
      raw: parsed,
      schemas,
      requestContext: {
        hasTools: schemas.length > 0,
        toolCount: mcp.tools.length,
        toolTypes: ['function'],
        hasThinking: false,
        hasReasoningObject: false,
        hasReasoningEffort: false,
        hasTemperature: false,
        hasStructuredOutput: false,
        hasOutputConfig: false,
        hasTextFormat: false,
        hasResponseFormat: false,
        hasBareSchemaResponseFormat: false,
        hasOpenAiJsonSchemaResponseFormat: false,
        hasInvalidInteractionsResponseFormat: false,
        hasLegacyResponseMimeType: false,
        hasLegacyResponseSchema: false,
        hasLegacyImageConfig: false,
        ...(nonAscii !== undefined
          ? { nonAsciiPointer: nonAscii.pointer, nonAsciiSample: nonAscii.sample }
          : {}),
      },
    };
  }

  // 2. Explicit `$schema` always identifies a standalone JSON Schema
  if (typeof parsed.$schema !== 'string' && isProviderRequestConfig(parsed)) {
    return parseProviderRequest(parsed, virtualName);
  }

  // 3. Check Standalone JSON Schema
  if (isStandaloneJsonSchema(parsed, virtualName)) {
    const name = typeof parsed.title === 'string' ? parsed.title : extractBaseName(virtualName);
    const schemas: ExtractedSchema[] = [
      {
        name,
        pointerPrefix: '',
        schema: parsed,
        role: 'standalone',
      },
    ];
    const nonAscii = findNonAsciiInSchemas(schemas, []);
    return {
      filePath: virtualName,
      kind: 'json-schema',
      raw: parsed,
      schemas,
      ...(nonAscii !== undefined
        ? {
            requestContext: {
              hasTools: false,
              toolCount: 0,
              toolTypes: [],
              hasThinking: false,
              hasReasoningObject: false,
              hasReasoningEffort: false,
              hasTemperature: false,
              hasStructuredOutput: false,
              hasOutputConfig: false,
              hasTextFormat: false,
              hasResponseFormat: false,
              hasBareSchemaResponseFormat: false,
              hasOpenAiJsonSchemaResponseFormat: false,
              hasInvalidInteractionsResponseFormat: false,
              hasLegacyResponseMimeType: false,
              hasLegacyResponseSchema: false,
              hasLegacyImageConfig: false,
              nonAsciiPointer: nonAscii.pointer,
              nonAsciiSample: nonAscii.sample,
            },
          }
        : {}),
    };
  }

  return null;
}
