import { describe, expect, it } from 'vitest';
import type { AgAiToolLabel } from 'ag-studio';
import { treasurerToolDisplay } from '@/app/dashboard/studio/treasurer/display';
import { TREASURER_TOOLS, type OutstandingData, type ProposalData, type ReminderData, type RotationData } from '@/app/dashboard/studio/treasurer/tools';

type LabelFn = (params: Record<string, unknown>) => AgAiToolLabel;
const labelOf = (tool: string): LabelFn => treasurerToolDisplay[tool].label as unknown as LabelFn;
const run = (tool: string, params: Record<string, unknown>) => labelOf(tool)(params);

const ok = <T>(data: T) => ({ success: true, data });
const fail = (...messages: string[]) => ({ success: false, issues: messages.map((message) => ({ message })) });

const outstandingOne: OutstandingData = {
  cycle: { number: 7, label: 'November 2026', dueOn: '2026-11-07' },
  target: '$100.00',
  outstandingTotal: '$50.00 (≈ KES 6,500)',
  outstanding: [
    { contributionId: 'c-grace-7', name: 'Grace Wanjiku', handle: 'grace', city: 'Nairobi', paysVia: 'PayPal', amount: '$50.00', status: 'invoiced', daysLate: 0, invoiceNumber: 'UMOJA-C7-GRACE', lastRemindedAt: null },
  ],
};

describe('treasurerToolDisplay: keys', () => {
  it('keys one display per treasurer tool name, so replayed threads render the same', () => {
    expect(Object.keys(treasurerToolDisplay).sort()).toEqual(
      [TREASURER_TOOLS.listOutstanding, TREASURER_TOOLS.rotation, TREASURER_TOOLS.remind, TREASURER_TOOLS.propose].sort(),
    );
    expect(TREASURER_TOOLS.listOutstanding).toBe('list_outstanding_members');
    expect(TREASURER_TOOLS.propose).toBe('propose_payout');
  });
});

describe('list_outstanding_members label', () => {
  const tool = TREASURER_TOOLS.listOutstanding;

  it('shows the running wording while the tool has not finished', () => {
    expect(run(tool, { status: 'running' })).toEqual({ text: "Checking who's behind" });
  });

  it('marks a cancelled run as stopped', () => {
    expect(run(tool, { status: 'cancelled' })).toEqual({ text: "Checking who's behind (stopped)" });
  });

  it('shows the failure wording when the tool returned an error', () => {
    expect(run(tool, { status: 'done', result: fail('database unreachable') })).toEqual({ text: "Couldn't load this cycle's contributions" });
  });

  it('names the cycle and counts outstanding members', () => {
    expect(run(tool, { status: 'done', result: ok(outstandingOne) })).toEqual({ text: 'Checked cycle 7 contributions', pill: '1 outstanding' });
  });

  it('says All paid when nobody is outstanding', () => {
    expect(run(tool, { status: 'done', result: ok({ ...outstandingOne, outstanding: [] }) })).toEqual({ text: 'Checked cycle 7 contributions', pill: 'All paid' });
  });

  it('falls back to a generic text when there is no open cycle', () => {
    expect(run(tool, { status: 'done', result: ok({ ...outstandingOne, cycle: null, outstanding: [] }) })).toEqual({ text: 'Checked contributions', pill: 'All paid' });
  });

  it('has no pill when a finished run carries no result', () => {
    const label = run(tool, { status: 'done' });
    expect(label.text).toBe('Checked contributions');
    expect(label.pill).toBeUndefined();
  });
});

describe('rotation_status label', () => {
  const tool = TREASURER_TOOLS.rotation;
  const rotation: RotationData = {
    cycle: { number: 7, label: 'November 2026', status: 'collecting', dueOn: '2026-11-07', payoutOn: '2026-11-08' },
    recipient: { name: 'Wanjiru Kamau', handle: 'wanjiru', city: 'Kisumu' },
    collected: '$150.00 (≈ KES 19,500)',
    target: '$200.00',
    paidCount: 3,
    memberCount: 4,
    potReady: false,
    payout: null,
    upNext: [],
  };

  it('shows the running wording while in progress', () => {
    expect(run(tool, { status: 'running' })).toEqual({ text: 'Checking the rotation' });
  });

  it('shows the failure wording on error', () => {
    expect(run(tool, { status: 'done', result: fail('boom') })).toEqual({ text: "Couldn't load the rotation" });
  });

  it('names the recipient and shows paid over member count', () => {
    expect(run(tool, { status: 'done', result: ok(rotation) })).toEqual({ text: 'Pot goes to Wanjiru Kamau', pill: '3/4 paid' });
  });

  it('shows Pot ready once the pot is complete', () => {
    expect(run(tool, { status: 'done', result: ok({ ...rotation, potReady: true, paidCount: 4 }) })).toEqual({ text: 'Pot goes to Wanjiru Kamau', pill: 'Pot ready' });
  });

  it('falls back to a generic text when there is no recipient', () => {
    expect(run(tool, { status: 'done', result: ok({ ...rotation, recipient: null }) })).toEqual({ text: 'Checked the rotation', pill: '3/4 paid' });
  });
});

describe('send_payment_reminder label', () => {
  const tool = TREASURER_TOOLS.remind;
  const sent: ReminderData = { contributionId: 'c-grace-7', memberName: 'Grace Wanjiku', handle: 'grace', invoiceNumber: 'UMOJA-C7-GRACE', sent: true };

  it('shows the running wording while sending', () => {
    expect(run(tool, { status: 'running', result: fail('stale error') })).toEqual({ text: 'Sending a PayPal reminder' });
  });

  it('marks a cancelled send as stopped', () => {
    expect(run(tool, { status: 'cancelled' })).toEqual({ text: 'Sending a PayPal reminder (stopped)' });
  });

  it('reports a failed send with the first issue, cut to 40 characters', () => {
    const label = run(tool, { status: 'done', result: fail('A'.repeat(45), 'second issue') });
    expect(label).toEqual({ text: 'Reminder not sent', pill: 'A'.repeat(40) });
    expect(label.pill).toHaveLength(40);
  });

  it('reports a failed send without a pill when there is no issue message', () => {
    const label = run(tool, { status: 'done', result: fail() });
    expect(label.text).toBe('Reminder not sent');
    expect(label.pill).toBeUndefined();
  });

  it('keeps a failed result without a done status on the running wording', () => {
    expect(run(tool, { status: 'running', result: fail('nope') })).toEqual({ text: 'Sending a PayPal reminder' });
  });

  it('names the member and the invoice number after a successful send', () => {
    expect(run(tool, { status: 'done', result: ok(sent) })).toEqual({ text: 'Reminded Grace Wanjiku via PayPal', pill: 'UMOJA-C7-GRACE' });
  });

  it('omits the pill after a successful send with no invoice number', () => {
    const label = run(tool, { status: 'done', result: ok({ ...sent, invoiceNumber: null }) });
    expect(label.text).toBe('Reminded Grace Wanjiku via PayPal');
    expect(label.pill).toBeUndefined();
  });

  it('reports a skipped reminder as reminded recently', () => {
    expect(run(tool, { status: 'done', result: ok({ ...sent, sent: false, note: 'throttled' }) })).toEqual({ text: 'Skipped Grace Wanjiku', pill: 'Reminded recently' });
  });

  it('reports a finished run with no result as a skipped reminder', () => {
    expect(run(tool, { status: 'done' })).toEqual({ text: 'Skipped reminder', pill: 'Reminded recently' });
  });
});

describe('propose_payout label', () => {
  const tool = TREASURER_TOOLS.propose;
  const proposal: ProposalData = {
    payoutId: '10000000-0000-4000-8000-000000000003',
    recipientName: 'Wanjiru Kamau',
    recipientHandle: 'wanjiru',
    amount: '$50.00',
    approvalsRequired: 3,
  };

  it('shows the running wording while proposing', () => {
    expect(run(tool, { status: 'running' })).toEqual({ text: 'Proposing the payout' });
  });

  it('marks a cancelled proposal as stopped', () => {
    expect(run(tool, { status: 'cancelled' })).toEqual({ text: 'Proposing the payout (stopped)' });
  });

  it('shows the rule refusal as Blocked when the server answered with the chama rules', () => {
    const issue = "Refused by the chama's rules: Grace Wanjiku is not scheduled for this cycle. No payout was proposed and no money moved.";
    expect(run(tool, { status: 'done', result: fail(issue) })).toEqual({ text: 'Payout refused by the chama rules', pill: 'Blocked' });
  });

  it('shows the other refusals with the reason, without the boilerplate', () => {
    expect(run(tool, { status: 'done', result: fail('The payout was not proposed: The pot is not complete yet. No money moved.') })).toEqual({
      text: 'Payout not proposed',
      pill: 'The pot is not complete yet',
    });
  });

  it('cuts a long refusal reason to 32 characters', () => {
    const label = run(tool, { status: 'done', result: fail(`The payout was not proposed: ${'B'.repeat(40)}. No money moved.`) });
    expect(label).toEqual({ text: 'Payout not proposed', pill: 'B'.repeat(32) });
  });

  it('has no pill when the refusal carries no message', () => {
    const label = run(tool, { status: 'done', result: fail() });
    expect(label.text).toBe('Payout not proposed');
    expect(label.pill).toBeUndefined();
  });

  it('shows the required approvals and the amount to recipient after a proposal', () => {
    expect(run(tool, { status: 'done', result: ok(proposal) })).toEqual({
      text: 'Payout proposed · awaiting 3 approvals',
      pill: '$50.00 → Wanjiru Kamau',
    });
  });

  it('leaves out an empty amount from the pill', () => {
    expect(run(tool, { status: 'done', result: ok({ ...proposal, amount: '' }) })).toEqual({
      text: 'Payout proposed · awaiting 3 approvals',
      pill: 'Wanjiru Kamau',
    });
  });

  it('assumes two approvals and no pill when a finished run carries no result', () => {
    const label = run(tool, { status: 'done' });
    expect(label.text).toBe('Payout proposed · awaiting 2 approvals');
    expect(label.pill).toBeUndefined();
  });
});
