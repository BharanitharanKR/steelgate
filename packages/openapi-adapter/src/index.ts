import { prefixToolName, type ToolDefinition } from '@steelgate/shared';

interface OpenApiParameter {
  name: string;
  in: 'path' | 'query' | 'header';
  required?: boolean;
  description?: string;
  schema?: Record<string, unknown>;
}

interface OpenApiOperation {
  operationId?: string;
  summary?: string;
  description?: string;
  parameters?: OpenApiParameter[];
  requestBody?: {
    content?: {
      'application/json'?: {
        schema?: Record<string, unknown>;
      };
    };
  };
}

export interface OpenApiSpec {
  openapi: string;
  info?: { title?: string; version?: string };
  servers?: Array<{ url: string }>;
  paths: Record<string, Record<string, OpenApiOperation>>;
}

export interface CompiledOpenApiTool {
  definition: ToolDefinition;
  method: string;
  pathTemplate: string;
  baseUrl: string;
  parameters: OpenApiParameter[];
}

const HTTP_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete']);

function sanitizeOpName(method: string, pathTemplate: string, operationId?: string): string {
  if (operationId?.trim()) {
    return operationId.trim().replace(/[^a-zA-Z0-9_-]/g, '_');
  }
  const normalizedPath = pathTemplate
    .replace(/\{([^}]+)\}/g, 'by_$1')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return `${method.toLowerCase()}_${normalizedPath || 'root'}`;
}

/**
 * Compile an OpenAPI 3.x document into namespaced SteelGate MCP tools.
 */
export function compileOpenApiTools(
  upstreamSlug: string,
  spec: OpenApiSpec,
  fallbackBaseUrl?: string
): CompiledOpenApiTool[] {
  const baseUrl = (spec.servers?.[0]?.url ?? fallbackBaseUrl ?? '').replace(/\/+$/, '');
  if (!baseUrl) {
    throw new Error('OpenAPI spec must define servers[0].url or provide a fallback base URL');
  }

  const tools: CompiledOpenApiTool[] = [];

  for (const [pathTemplate, pathItem] of Object.entries(spec.paths ?? {})) {
    for (const [methodKey, operation] of Object.entries(pathItem ?? {})) {
      const method = methodKey.toLowerCase();
      if (!HTTP_METHODS.has(method)) continue;

      const originalName = sanitizeOpName(method, pathTemplate, operation.operationId);
      const properties: Record<string, unknown> = {};
      const required: string[] = [];

      for (const param of operation.parameters ?? []) {
        properties[param.name] = {
          ...(param.schema ?? { type: 'string' }),
          ...(param.description ? { description: param.description } : {}),
        };
        if (param.required) {
          required.push(param.name);
        }
      }

      const bodySchema = operation.requestBody?.content?.['application/json']?.schema;
      if (bodySchema) {
        properties.body = bodySchema;
      }

      const riskLevel =
        method === 'delete' ? 'high' : method === 'get' ? 'low' : 'medium';

      tools.push({
        method: method.toUpperCase(),
        pathTemplate,
        baseUrl,
        parameters: operation.parameters ?? [],
        definition: {
          qualifiedName: prefixToolName(upstreamSlug, originalName),
          upstreamSlug,
          originalName,
          description: operation.summary ?? operation.description ?? `${method.toUpperCase()} ${pathTemplate}`,
          inputSchema: {
            type: 'object',
            properties,
            ...(required.length > 0 ? { required } : {}),
          },
          enabled: true,
          riskLevel,
        },
      });
    }
  }

  return tools;
}

/**
 * Execute a compiled OpenAPI tool against its target base URL with injected secret headers.
 */
export async function executeOpenApiTool(
  tool: CompiledOpenApiTool,
  args: Record<string, unknown>,
  headers: Record<string, string> = {}
): Promise<{ status: number; body: unknown }> {
  let resolvedPath = tool.pathTemplate;
  const query = new URLSearchParams();

  for (const param of tool.parameters) {
    const val = args[param.name];
    if (val === undefined) continue;
    if (param.in === 'path') {
      resolvedPath = resolvedPath.replace(`{${param.name}}`, encodeURIComponent(String(val)));
    } else if (param.in === 'query') {
      query.set(param.name, String(val));
    }
  }

  const qs = query.toString();
  const url = `${tool.baseUrl}${resolvedPath}${qs ? `?${qs}` : ''}`;
  const hasBody = args.body !== undefined && tool.method !== 'GET';

  const res = await fetch(url, {
    method: tool.method,
    headers: {
      Accept: 'application/json',
      ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: hasBody ? JSON.stringify(args.body) : undefined,
  });

  const text = await res.text();
  try {
    return { status: res.status, body: JSON.parse(text) };
  } catch {
    return { status: res.status, body: text };
  }
}
