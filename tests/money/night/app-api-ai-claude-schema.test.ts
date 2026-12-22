import { describe, expect, it } from 'vitest';
import { toClaudeInputSchema } from '@/app/api/ai/claude/schema';

describe('toClaudeInputSchema', () => {
  it('replaces non-object parameters with an empty object schema and says so', () => {
    for (const parameters of [undefined, null, 'text', 42, ['a']]) {
      expect(toClaudeInputSchema(parameters)).toEqual({
        schema: { type: 'object', properties: {} },
        changes: ['non-object parameters replaced with an empty object schema'],
      });
    }
  });

  it('passes an already valid object schema through untouched with no changes', () => {
    const parameters = {
      type: 'object',
      properties: { query: { type: 'string', enum: ['a', 'b'], description: 'Search text' } },
      required: ['query'],
    };
    expect(toClaudeInputSchema(parameters)).toEqual({ schema: parameters, changes: [] });
  });

  it('strips the { not: {} } undefined sentinel from a property union and collapses the single branch', () => {
    const result = toClaudeInputSchema({
      type: 'object',
      properties: { note: { anyOf: [{ type: 'string' }, { not: {} }] } },
    });
    expect(result.schema).toEqual({ type: 'object', properties: { note: { type: 'string' } } });
    expect(result.changes).toEqual(['stripped undefined sentinels']);
  });

  it('keeps the outer description when collapsing a sentinel union to its only branch', () => {
    const result = toClaudeInputSchema({
      type: 'object',
      properties: { pick: { description: 'Pick one', anyOf: [{ type: 'number' }, { not: {} }] } },
    });
    expect(result.schema).toEqual({ type: 'object', properties: { pick: { type: 'number', description: 'Pick one' } } });
  });

  it('removes only the sentinel branch from a union with several real branches', () => {
    const result = toClaudeInputSchema({
      type: 'object',
      properties: { value: { oneOf: [{ type: 'string' }, { type: 'number' }, { not: {} }] } },
    });
    expect(result.schema).toEqual({
      type: 'object',
      properties: { value: { oneOf: [{ type: 'string' }, { type: 'number' }] } },
    });
  });

  it('removes $schema and $id from the root and records it', () => {
    const result = toClaudeInputSchema({
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      $id: 'urn:tool:search',
      type: 'object',
      properties: { q: { type: 'string' } },
    });
    expect(result).toEqual({
      schema: { type: 'object', properties: { q: { type: 'string' } } },
      changes: ['removed $schema/$id'],
    });
  });

  it('merges a root anyOf of object branches: all properties, required only where every branch requires', () => {
    const result = toClaudeInputSchema({
      anyOf: [
        {
          type: 'object',
          description: 'first',
          properties: { a: { type: 'string' }, b: { type: 'number' } },
          required: ['a', 'b'],
        },
        {
          type: 'object',
          description: 'second',
          properties: { c: { type: 'boolean' } },
          required: ['a'],
        },
      ],
    });
    expect(result).toEqual({
      schema: {
        type: 'object',
        description: 'One of: first | second',
        properties: { a: { type: 'string' }, b: { type: 'number' }, c: { type: 'boolean' } },
        required: ['a'],
      },
      changes: ['merged root anyOf of 2 object branches'],
    });
  });

  it('omits required entirely when no property is required by every branch', () => {
    const result = toClaudeInputSchema({
      oneOf: [
        { type: 'object', properties: { a: { type: 'string' } }, required: ['a'] },
        { type: 'object', properties: { b: { type: 'string' } } },
      ],
    });
    expect(result.schema).toEqual({
      type: 'object',
      properties: { a: { type: 'string' }, b: { type: 'string' } },
    });
    expect(result.schema).not.toHaveProperty('required');
    expect(result.changes).toEqual(['merged root oneOf of 2 object branches']);
  });

  it('keeps an existing root description instead of building one from the branches', () => {
    const result = toClaudeInputSchema({
      description: 'Find a record',
      allOf: [{ properties: { id: { type: 'string' } } }],
    });
    expect(result).toEqual({
      schema: { description: 'Find a record', type: 'object', properties: { id: { type: 'string' } } },
      changes: ['merged root allOf of 1 object branches'],
    });
  });

  it('drops a root union whose branches are not objects and keeps the root description', () => {
    const result = toClaudeInputSchema({
      anyOf: [{ type: 'string' }, { type: 'number' }],
      description: 'Value',
    });
    expect(result).toEqual({
      schema: { type: 'object', properties: {}, description: 'Value' },
      changes: ['dropped root anyOf with non-object branches'],
    });
  });

  it('adds type object to a root that has properties but no type', () => {
    const result = toClaudeInputSchema({ properties: { a: { type: 'string' } } });
    expect(result).toEqual({
      schema: { type: 'object', properties: { a: { type: 'string' } } },
      changes: ['added type: object to root'],
    });
  });

  it('replaces a scalar root with an empty object schema and keeps its description', () => {
    expect(toClaudeInputSchema({ type: 'string', description: 'A name' })).toEqual({
      schema: { type: 'object', properties: {}, description: 'A name' },
      changes: ['replaced non-object root with an empty object schema'],
    });
  });

  it('replaces a root with no properties and no description with a bare empty object schema', () => {
    expect(toClaudeInputSchema({ type: 'null' })).toEqual({
      schema: { type: 'object', properties: {} },
      changes: ['replaced non-object root with an empty object schema'],
    });
  });
});
