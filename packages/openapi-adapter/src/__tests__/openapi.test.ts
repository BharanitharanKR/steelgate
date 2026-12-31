import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { compileOpenApiTools, type OpenApiSpec } from '../index.ts';

describe('compileOpenApiTools', () => {
  it('compiles OpenAPI paths into namespaced MCP ToolDefinitions with risk levels', () => {
    const spec: OpenApiSpec = {
      openapi: '3.1.0',
      servers: [{ url: 'https://api.example.com' }],
      paths: {
        '/users/{id}': {
          get: {
            operationId: 'getUser',
            summary: 'Fetch user by ID',
            parameters: [{ name: 'id', in: 'path', required: true }],
          },
          delete: {
            summary: 'Delete user',
            parameters: [{ name: 'id', in: 'path', required: true }],
          },
        },
      },
    };

    const compiled = compileOpenApiTools('crm', spec);
    assert.equal(compiled.length, 2);
    assert.equal(compiled[0].definition.qualifiedName, 'crm__getUser');
    assert.equal(compiled[0].definition.riskLevel, 'low');
    assert.equal(compiled[1].definition.qualifiedName, 'crm__delete_users_by_id');
    assert.equal(compiled[1].definition.riskLevel, 'high');
  });
});
