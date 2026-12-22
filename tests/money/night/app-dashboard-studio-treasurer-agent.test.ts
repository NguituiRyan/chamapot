import { describe, expect, it, vi } from 'vitest';
import type { AgAiAgentApi, AgAiTool } from 'ag-studio';
import { TREASURER_AGENT_ID, TREASURER_DELEGATES, treasurerAgent } from '@/app/dashboard/studio/treasurer/agent';

// A stand-in for Studio's agent API: only the schema and widget catalogue the instructions read.
function fakeApi(overrides: { schema?: unknown; catalogue?: unknown } = {}): AgAiAgentApi {
  const schema = overrides.schema ?? {
    description: 'Chama ledger',
    tables: [
      {
        name: 'contributions',
        reference: '@table[contributions]',
        description: 'One row per payment',
        fields: [
          { name: 'amount', reference: '@field[contributions.amount]' },
          { name: 'status', reference: '@field[contributions.status]' },
        ],
      },
      {
        name: 'members',
        reference: '@table[members]',
        fields: [{ name: 'handle', reference: '@field[members.handle]' }],
      },
    ],
  };
  const catalogue = overrides.catalogue ?? [
    { type: 'kpi', name: 'KPI', description: 'One big number' },
    { type: 'table', name: 'Table', description: 'Rows of data' },
  ];
  return {
    getAiContext: () => ({ schema: () => schema, catalogue: () => catalogue }),
  } as unknown as AgAiAgentApi;
}

const instructionsFor = (api: AgAiAgentApi, chamaTools: AgAiTool[] = []) =>
  (treasurerAgent(chamaTools).instructions as unknown as (ctx: { api: AgAiAgentApi }) => string)({ api });

describe('treasurer agent identity', () => {
  it('registers the agent as "treasurer" with the documented name and description', () => {
    const agent = treasurerAgent([]);
    expect(TREASURER_AGENT_ID).toBe('treasurer');
    expect(agent.id).toBe('treasurer');
    expect(agent.name).toBe('Treasurer');
    expect(agent.description).toBe(
      "Umoja Sisters' AI treasurer: explains contributions and the rotation, sends PayPal reminders, proposes payouts for two officials to approve, and builds dashboard widgets.",
    );
  });

  it('delegates only to the built-in Data, Planning, Page and Widget agents, never the Lead', () => {
    expect([...TREASURER_DELEGATES]).toEqual(['data', 'planning', 'page', 'widget']);
    expect(TREASURER_DELEGATES).not.toContain('lead');
  });
});

describe('treasurer agent tools', () => {
  it('lists read-only Studio tools, then the chama tools, then plan, rename and delegation, in that order', () => {
    const chamaTools = ['list_outstanding_members', 'rotation_status', 'send_payment_reminder', 'propose_payout'].map(
      (name) => ({ tool: name }) as unknown as AgAiTool,
    );
    const marker = (tool: string) => ({ tool });
    const studio = {
      viewReport: vi.fn(() => marker('viewReport')),
      viewPage: vi.fn(() => marker('viewPage')),
      viewSchema: vi.fn(() => marker('viewSchema')),
      executeQuery: vi.fn(() => marker('executeQuery')),
    };
    const tools = {
      plan: {
        view: vi.fn(() => marker('plan.view')),
        update: vi.fn(() => marker('plan.update')),
        clear: vi.fn(() => marker('plan.clear')),
      },
      renameThread: vi.fn(() => marker('renameThread')),
      delegateTo: vi.fn(() => marker('delegateTo')),
    };

    const build = treasurerAgent(chamaTools as AgAiTool[]).tools as unknown as (ctx: unknown) => { tool: string }[];
    const result = build({ studio, tools });

    expect(result.map((t) => t.tool)).toEqual([
      'viewReport',
      'viewPage',
      'viewSchema',
      'executeQuery',
      'list_outstanding_members',
      'rotation_status',
      'send_payment_reminder',
      'propose_payout',
      'plan.view',
      'plan.update',
      'plan.clear',
      'renameThread',
      'delegateTo',
    ]);
    expect(result[4]).toBe(chamaTools[0]);
    expect(tools.delegateTo).toHaveBeenCalledWith(['data', 'planning', 'page', 'widget']);
  });
});

describe('treasurer agent instructions', () => {
  it('opens with the role and names the chama, its members and the monthly contribution', () => {
    const text = instructionsFor(fakeApi());
    expect(text.startsWith('## Role\nYou are the Treasurer\'s assistant for Umoja Sisters, a chama')).toBe(true);
    expect(text).toContain('Each member contributes $50 a month');
  });

  it('names the chama tools exactly as the TREASURER_TOOLS constants spell them', () => {
    const text = instructionsFor(fakeApi());
    expect(text).toContain('The most you can do is propose_payout: it creates a proposal');
    expect(text).toContain("- list_outstanding_members: who hasn't paid this cycle");
    expect(text).toContain("- rotation_status: this cycle's recipient, collected vs target");
    expect(text).toContain('- send_payment_reminder: one PayPal invoice reminder per call');
    expect(text).toContain('- propose_payout: check rotation_status first.');
  });

  it('renders the Studio schema as a data overview with fields and references', () => {
    const text = instructionsFor(fakeApi());
    expect(text).toContain(
      '## Data overview\n' +
        'Chama ledger\n' +
        '- contributions @table[contributions]: One row per payment\n' +
        '  Fields: amount (@field[contributions.amount]), status (@field[contributions.status])\n' +
        '- members @table[members]\n' +
        '  Fields: handle (@field[members.handle])\n' +
        '\n' +
        '## Widget catalogue\n',
    );
  });

  it('ends with the widget catalogue, one line per widget type', () => {
    const text = instructionsFor(fakeApi());
    expect(text.endsWith('## Widget catalogue\n- kpi (KPI): One big number\n- table (Table): Rows of data')).toBe(true);
  });

  it('leaves the data overview empty when the schema has no description and no tables', () => {
    const text = instructionsFor(fakeApi({ schema: { description: '', tables: [] } }));
    expect(text).toContain('## Data overview\n\n\n## Widget catalogue\n');
  });

  it('propagates a failing Studio schema read instead of returning partial instructions', () => {
    const api = {
      getAiContext: () => ({
        schema: () => {
          throw new Error('schema unavailable');
        },
        catalogue: () => [],
      }),
    } as unknown as AgAiAgentApi;
    expect(() => instructionsFor(api)).toThrow('schema unavailable');
  });
});
