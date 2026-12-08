import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  parseLedgerJson,
  stringifyLedgerJson,
} from '../skills/commitment-ledger/scripts/check-list.mjs';

const sample = JSON.parse(readFileSync(new URL('../examples/acme-rollout.v1.json', import.meta.url), 'utf8'));
const command = fileURLToPath(new URL('../skills/commitment-ledger/scripts/check-list.mjs', import.meta.url));

function workspace(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'ledger-check-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));

  function snapshot() {
    return readdirSync(cwd).sort().map(name => [name, readFileSync(join(cwd, name))]);
  }

  return {
    put(name, value) {
      writeFileSync(join(cwd, name), typeof value === 'string' ? value : JSON.stringify(value));
    },
    run(...args) {
      const before = snapshot();
      const result = spawnSync(process.execPath, [command, ...args], { cwd, encoding: 'utf8', timeout: 5000 });
      assert.ifError(result.error);
      assert.deepEqual(snapshot(), before, 'the command must never create or overwrite a file');
      assert.equal(result.signal, null);
      return result;
    },
  };
}

function verify(t, ledger, code = 0, diagnostic) {
  const dir = workspace(t);
  dir.put('list.json', ledger);
  const result = dir.run('list.json');
  assert.equal(result.status, code, result.stderr);
  if (diagnostic) assert.match(result.stderr, diagnostic);
  return result;
}

function evidence(id, quote, sourceDate = '2026-11-24', speaker = 'Dana', effect = 'Update recorded.') {
  return { id, sourceId: 'source-' + id, label: 'Synthetic note', sourceDate, speaker, quote, effect };
}

function openWith(entry) {
  const ledger = structuredClone(sample);
  ledger.commitments[0].history.push(structuredClone(entry));
  return ledger;
}

function completedWith(entry, recipient = 'Acme') {
  const ledger = openWith(entry);
  const row = ledger.commitments[0];
  row.status = 'Completed';
  row.completion = { confirmedBy: 'Dana', evidenceId: entry.id, proofType: 'delivery', recipient };
  return ledger;
}

const weekTwo = evidence('delivery-24', 'Dana sent the rollout plan to the client Monday morning.');

test('Node below 22 exits with version guidance before reading input', () => {
  const preload = `
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    Object.defineProperty(process.versions, 'node', { value: '20.19.0' });
    Object.defineProperty(process, 'version', { value: 'v20.19.0' });
    fs.readFileSync = () => {
      process.stderr.write('Unexpected file read\\n');
      throw new Error('Input was read before the Node version check.');
    };
    syncBuiltinESMExports();
  `;
  const module = 'data:text/javascript,' + encodeURIComponent(preload);
  for (const args of [['list.json'], ['--import-desk', 'desk.json']]) {
    const result = spawnSync(process.execPath, ['--import', module, command, ...args], {
      encoding: 'utf8',
      timeout: 5000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 2, result.stderr);
    assert.equal(result.stderr, 'Commitment Ledger needs Node 22 or newer. You have v20.19.0.\n');
    assert.equal(result.stdout, '');
  }
});

test('Acme rollout keeps both promises Open, moves the date to Nov 23, and keeps all four quotes', t => {
  verify(t, sample);
  assert.deepEqual(sample.commitments.map(row => [row.owner, row.due, row.status]), [
    ['Dana', '2026-11-23', 'Open'],
    ['Alex at Acme', null, 'Open'],
  ]);
  assert.deepEqual(sample.commitments.flatMap(row => row.history.map(entry => entry.quote)), [
    "I'll send the rollout plan Friday.",
    'Monday works for us instead.',
    'The draft is ready.',
    "I'll ask IT about a test account.",
  ]);
});

test('second-week delivery closes only Dana and keeps the original date and quotes', t => {
  const ledger = completedWith(weekTwo);
  verify(t, ledger);
  const [dana, alex] = ledger.commitments;
  assert.equal(dana.due, '2026-11-23');
  assert.deepEqual(dana.history.slice(0, -1), sample.commitments[0].history);
  assert.equal(dana.history.at(-1).quote, weekTwo.quote);
  assert.deepEqual(alex, sample.commitments[1]);
});

test('missing evidence stays Open and names the proof still needed', t => {
  const entry = evidence('missing-destination', 'Dana sent the rollout plan.');
  const ledger = openWith(entry);
  ledger.commitments[0].questions.push('Who received the rollout plan?');
  verify(t, ledger);
  verify(t, completedWith(entry), 1, /acme-rollout-plan.*completion/i);
  const unnamed = completedWith(weekTwo);
  unnamed.commitments[0].completion.confirmedBy = '';
  verify(t, unnamed, 1, /acme-rollout-plan.*confirm/i);
});

test('conflicting dates remain Unresolved with both quotes and no active date', t => {
  const ledger = structuredClone(sample);
  const row = ledger.commitments[0];
  row.history.push(
    evidence('conflict-26', 'The rollout plan is due November 26, 2026.'),
    evidence('conflict-27', 'The rollout plan is due November 27, 2026.'),
  );
  row.due = null;
  row.dueEvidenceId = null;
  row.status = 'Unresolved';
  row.questions.push('Which date was agreed?');
  verify(t, ledger);
  assert.deepEqual(row.history.slice(0, 3), sample.commitments[0].history);
  assert.deepEqual(row.history.slice(-2).map(entry => entry.quote), [
    'The rollout plan is due November 26, 2026.',
    'The rollout plan is due November 27, 2026.',
  ]);
});

test('replayed second-week update checks identically and a duplicate event is rejected', t => {
  const ledger = completedWith(weekTwo);
  const dir = workspace(t);
  dir.put('list.json', ledger);
  const first = dir.run('list.json');
  const repeat = dir.run('list.json');
  assert.equal(first.status, 0, first.stderr);
  assert.deepEqual([repeat.status, repeat.stdout, repeat.stderr], [first.status, first.stdout, first.stderr]);
  ledger.commitments[0].history.push({ ...weekTwo, id: 'repeated-event' });
  verify(t, ledger, 1, /acme-rollout-plan.*history/i);
});

test('internal hand-off stays Open even if the update mentions the client', t => {
  const entry = evidence('review', 'Dana sent the rollout plan to an internal reviewer.');
  verify(t, openWith(entry));
  verify(t, completedWith(entry), 1, /acme-rollout-plan.*completion/i);
  const mixed = evidence('mixed', 'Dana sent the rollout plan to an internal reviewer for Acme.');
  verify(t, completedWith(mixed), 1, /acme-rollout-plan.*completion/i);
});

test('conditional promise closes only with positive approval that preceded delivery', t => {
  const promised = evidence('conditional', "I'll send the final budget to Acme on November 27, 2026 if finance approves.");
  const delivered = evidence('budget-delivered', 'I sent the final budget to the client.', '2026-11-26');
  const matched = evidence('finance-approved',
    'Finance approved the final budget before Dana sent it on November 26, 2026.',
    '2026-11-27', 'Finance');
  const late = evidence('finance-late', 'Finance approved today.', '2026-11-27', 'Finance');
  const unrelated = evidence('finance-unrelated',
    'Finance approved the office move before Dana sent it on November 26, 2026.', '2026-11-27', 'Finance');

  function budget(status, approval, metEvidenceId) {
    const ledger = openWith(promised);
    const row = ledger.commitments[0];
    row.history = [promised, delivered, ...(approval ? [approval] : [])];
    row.title = 'Send the final budget';
    row.due = '2026-11-27';
    row.dueEvidenceId = promised.id;
    row.status = status;
    row.conditions = [{ text: 'if finance approves', evidenceId: promised.id, metEvidenceId }];
    row.completion = status === 'Completed'
      ? { confirmedBy: 'Dana', evidenceId: delivered.id, proofType: 'delivery', recipient: 'Acme' }
      : null;
    return ledger;
  }

  verify(t, budget('Open', null, null));
  verify(t, budget('Completed', null, null), 1, /acme-rollout-plan.*conditions/i);
  const omitted = budget('Completed', null, null);
  omitted.commitments[0].conditions = [];
  verify(t, omitted, 1, /acme-rollout-plan.*conditions/i);
  for (const agreement of ['Dana agreed to send', 'Dana promised to send']) {
    const variant = structuredClone(omitted);
    variant.commitments[0].history[0].quote =
      agreement + ' the final budget to Acme on November 27, 2026 if finance approves.';
    verify(t, variant, 1, /acme-rollout-plan.*conditions/i);
  }
  const bareApproval = evidence('finance-bare', 'Finance approved.', '2026-11-25', 'Finance');
  verify(t, budget('Completed', bareApproval, bareApproval.id), 1, /acme-rollout-plan.*conditions/i);
  verify(t, budget('Completed', matched, matched.id));
  verify(t, budget('Open', late, null));
  verify(t, budget('Completed', late, late.id), 1, /acme-rollout-plan.*conditions/i);
  verify(t, budget('Completed', unrelated, unrelated.id), 1, /acme-rollout-plan.*conditions/i);
});

test('explicit prerequisites cannot disappear when the wording cannot establish proof', t => {
  const promises = [
    'Dana will send the rollout plan to Acme if Finance does not object.',
    'Dana will send the rollout plan to Acme if Finance approves. Can you confirm the date?',
    'Dana will send the rollout plan Friday pending finance approval.',
    'Dana will send the rollout plan to Acme provided Finance approves.',
    'Dana will send the rollout plan to Acme contingent on finance approval.',
    'Dana will send the rollout plan to Acme assuming Finance approves.',
    'Dana will send the rollout plan to Acme. Pending finance approval.',
    'Dana will send the rollout plan to Acme. Pending finance approval, per the agreement.',
    'Dana will send the rollout plan to Acme. The rollout plan delivery is contingent on finance approval.',
    'The rollout plan delivery is contingent on finance approval.',
    'Dana will send the rollout plan to Acme unless Finance objects.',
  ];
  for (const [index, quote] of promises.entries()) {
    const ledger = completedWith(weekTwo);
    const row = ledger.commitments[0];
    row.history.unshift(evidence('qualifier-' + index, quote, '2026-11-16'));
    verify(t, ledger, 1, /acme-rollout-plan.*conditions/i);
  }
});

test('unrelated text and a separate follow-up question do not establish a prerequisite', t => {
  const ledger = completedWith(weekTwo);
  ledger.commitments[0].history.unshift(evidence('another-topic',
    'Dana will send the rollout plan to Acme. The company picnic is pending finance approval. Can you confirm the date?',
    '2026-11-16'));
  verify(t, ledger);
});

for (const [name, quote] of [
  ['draft', 'Dana sent a draft of the rollout plan to Acme.'],
  ['review copy', 'Dana sent the rollout plan to Acme for review.'],
  ['wrong recipient', 'Dana sent the rollout plan to Beta.'],
  ['negation', 'Dana has not sent the rollout plan to Acme.'],
  ['question', 'Dana sent the rollout plan to Acme?'],
  ['wrong item', 'Dana sent the rollout schedule to Acme.'],
]) {
  test('rejects closure with ' + name, t => {
    verify(t, completedWith(evidence('blocked-delivery', quote)), 1, /acme-rollout-plan.*completion/i);
  });
}

test('a dated owner confirmation can close an action with no recipient', t => {
  const entry = evidence('checklist-updated', 'I updated the internal checklist.');
  const ledger = completedWith(entry, null);
  const row = ledger.commitments[0];
  row.title = 'Update the internal checklist';
  row.due = null;
  row.dueEvidenceId = null;
  row.history = [entry];
  row.intendedRecipient = { kind: 'none', name: null, party: null, basis: 'caller', evidenceId: null };
  row.completion.proofType = 'owner_confirmation';
  verify(t, ledger);
});

test('rejects a missing date, wrong confirmer or unrelated recipient reference in closure proof', t => {
  for (const update of [
    row => { row.history.at(-1).sourceDate = null; },
    row => { row.completion.confirmedBy = 'Alex'; },
    row => { row.completion.recipient = 'Beta'; },
    row => { row.completion.evidenceId = 'acme-h3'; },
    row => { row.intendedRecipient = { kind: 'unknown', name: null, party: null, basis: null, evidenceId: null }; },
  ]) {
    const ledger = completedWith(weekTwo);
    update(ledger.commitments[0]);
    verify(t, ledger, 1, /acme-rollout-plan.*(?:completion|intendedRecipient)/i);
  }
});

test('delivery to a named party cannot establish that party as the previously agreed recipient', t => {
  const delivery = evidence('send-to-beta', 'Dana sent the rollout plan to Beta.');
  const ledger = completedWith(delivery, 'Beta');
  ledger.commitments[0].intendedRecipient = {
    kind: 'recipient', name: 'Beta', party: 'client', basis: 'source', evidenceId: delivery.id,
  };
  verify(t, ledger, 1, /acme-rollout-plan.*intendedRecipient/i);
});

test('a caller target cannot override a different recipient stated in the agreement', t => {
  const delivery = evidence('sent-to-beta', 'Dana sent the rollout plan to Beta.');
  const ledger = completedWith(delivery, 'Beta');
  const row = ledger.commitments[0];
  row.history.unshift(evidence('agreed-acme', 'Dana will send the rollout plan to Acme.', '2026-11-16'));
  row.intendedRecipient = {
    kind: 'recipient', name: 'Beta', party: 'client', basis: 'caller', evidenceId: null,
  };
  verify(t, ledger, 1, /acme-rollout-plan.*intendedRecipient/i);
});

test('a later dated delivery denial holds the row despite source or array order', t => {
  for (const denial of [
    evidence('recipient-denial', 'Acme did not receive the rollout plan.', '2026-11-25', 'Alex at Acme'),
    evidence('owner-denial', 'Dana did not send the rollout plan to Acme.', '2026-11-25'),
  ]) {
    const ledger = completedWith(weekTwo);
    const row = ledger.commitments[0];
    row.history.splice(row.history.length - 1, 0, denial);
    verify(t, ledger, 1, /acme-rollout-plan.*completion/i);
    row.status = 'Unresolved';
    row.completion = null;
    verify(t, ledger);
  }
  const recovered = completedWith(weekTwo);
  recovered.commitments[0].history.push(
    evidence('older-pending', 'Dana did not send the rollout plan to Acme.', '2026-11-22'),
  );
  verify(t, recovered);
});

test('a generic client reference cannot close when the list has two client destinations', t => {
  const ledger = completedWith(weekTwo);
  ledger.commitments[1].intendedRecipient = {
    kind: 'recipient', name: 'Beta', party: 'client', basis: 'caller', evidenceId: null,
  };
  verify(t, ledger, 1, /acme-rollout-plan.*completion/i);
});

test('rejects unsupported, invalid, ambiguous, and dangling dates', t => {
  for (const update of [
    row => { row.due = '2026-11-24'; },
    row => { row.due = '2026-02-30'; },
    row => { row.dueEvidenceId = null; },
    row => { row.dueEvidenceId = 'acme-h3'; },
    row => { row.dueEvidenceId = 'missing'; },
    row => { row.history[1].quote = 'Next Monday works.'; },
  ]) {
    const ledger = structuredClone(sample);
    update(ledger.commitments[0]);
    verify(t, ledger, 1, /acme-rollout-plan.*due/i);
  }
});

test('an unrelated or tentative date cannot establish a new deadline', t => {
  for (const quote of ['Friday works for the company picnic instead.', 'Maybe Friday works for us instead.']) {
    const entry = evidence('other-date', quote);
    const ledger = openWith(entry);
    ledger.commitments[0].due = '2026-11-27';
    ledger.commitments[0].dueEvidenceId = entry.id;
    verify(t, ledger, 1, /acme-rollout-plan.*due/i);
  }
});

test('optional source check binds each exact quote to its source ID', t => {
  const dir = workspace(t);
  dir.put('list.json', sample);
  const sources = sample.commitments.flatMap(row => row.history.map(entry => ({
    id: entry.sourceId, text: 'Fictional note. ' + entry.quote,
    date: entry.sourceDate, speaker: entry.speaker,
  })));
  dir.put('notes.json', { sources });
  const args = ['list.json', '--sources', 'notes.json'];
  const accepted = dir.run(...args);
  assert.equal(accepted.status, 0, accepted.stderr);
  sources[0].text = "I'll send the rollout plan friday.";
  dir.put('notes.json', { sources });
  const rejected = dir.run(...args);
  assert.equal(rejected.status, 1, rejected.stderr);
  assert.match(rejected.stderr, /acme-rollout-plan.*history/i);
  assert.equal(dir.run('list.json', '--sources', 'missing.json').status, 2);
});

function deskExport(overrides = {}) {
  return {
    format: 'executive-operating-desk', version: 1, extensions: { retained: true },
    commitments: [{
      owner: 'Dana', title: 'Send the rollout plan', due: '2026-11-23', status: 'Open',
      history: [
        { label: 'Monday, Nov 16, 2026 · Dana', quote: "I'll send the rollout plan Friday.", effect: 'Original deadline: Friday, Nov 20, 2026.' },
        { label: 'Thursday, Nov 19, 2026 · Alex at Acme', quote: 'Monday works for us instead.', effect: 'Deadline moved from Friday, Nov 20, 2026 to Monday, Nov 23, 2026.' },
        { label: 'Friday, Nov 20, 2026 · Dana', quote: 'The draft is ready.', effect: 'Draft ready. Delivery unconfirmed.' },
      ],
      ...overrides,
    }],
  };
}

test('Desk round trip keeps the original bytes, fields and history and repeated hash changes nothing', t => {
  const dir = workspace(t);
  const original = deskExport();
  const text = JSON.stringify(original, null, 3) + '\r\n';
  dir.put('desk.json', text);
  const first = dir.run('--import-desk', 'desk.json');
  assert.equal(first.status, 0, first.stderr);
  const ledger = JSON.parse(first.stdout);
  assert.equal(ledger.deskSources.length, 1);
  const [originalSource] = ledger.deskSources;
  const [row] = ledger.commitments;
  assert.equal(originalSource.text, text);
  assert.equal(originalSource.sha256, createHash('sha256').update(text).digest('hex'));
  assert.equal(row.deskSourceHash, originalSource.sha256);
  assert.equal(row.deskRowIndex, 0);
  const fields = ({ owner, title, due, status }) => ({ owner, title, due, status });
  assert.deepEqual(fields(row), fields(original.commitments[0]));
  assert.deepEqual(row.history.map(({ label, quote, effect }) => ({ label, quote, effect })), original.commitments[0].history);
  assert.equal(dir.run('--import-desk', 'desk.json').stdout, first.stdout);
  dir.put('current.json', first.stdout);
  assert.equal(dir.run('current.json').status, 0);
  const repeated = dir.run('--import-desk', 'desk.json', '--existing', 'current.json');
  assert.equal(repeated.status, 0, repeated.stderr);
  assert.equal(repeated.stdout, first.stdout);
});

test('an unproven legacy closure reopens and preserves the saved Completed state', t => {
  const dir = workspace(t);
  const original = deskExport({ status: 'Completed' });
  original.commitments[0].history.push({ label: 'Your confirmation', quote: 'I confirmed delivery.', effect: 'Status changed to Completed.' });
  const text = JSON.stringify(original);
  dir.put('desk.json', text);
  const result = dir.run('--import-desk', 'desk.json');
  assert.equal(result.status, 0, result.stderr);
  const ledger = JSON.parse(result.stdout);
  const [row] = ledger.commitments;
  assert.equal(row.status, 'Open');
  assert.equal(row.completion, null);
  assert.ok(row.questions.length);
  assert.match(result.stderr, /proof|quote|confirm/i);
  assert.equal(ledger.deskSources[0].text, text);
  assert.equal(JSON.parse(ledger.deskSources[0].text).commitments[0].status, 'Completed');
  dir.put('ledger.json', result.stdout);
  assert.equal(dir.run('ledger.json').status, 0);
});

test('a legacy closure with dated exact proof and an independently agreed recipient stays Completed', t => {
  const dir = workspace(t);
  const history = [
    { label: 'Monday, Nov 16, 2026 · Dana', quote: "I'll send the rollout plan to Acme.", effect: 'Commitment recorded.' },
    { label: 'Monday, Nov 23, 2026 · Dana', quote: 'Dana sent the rollout plan to Acme.', effect: 'Completed.' },
  ];
  dir.put('desk.json', deskExport({ due: null, status: 'Completed', history }));
  const result = dir.run('--import-desk', 'desk.json');
  assert.equal(result.status, 0, result.stderr);
  const [row] = JSON.parse(result.stdout).commitments;
  assert.equal(row.status, 'Completed');
  assert.equal(row.completion.confirmedBy, 'Dana');
  assert.equal(row.completion.recipient, 'Acme');
  assert.equal(row.history.find(entry => entry.id === row.completion.evidenceId).quote, history[1].quote);
  dir.put('ledger.json', result.stdout);
  assert.equal(dir.run('ledger.json').status, 0);
});

test('legacy date exception warns only for an unchanged date in an intact matching export', t => {
  const dir = workspace(t);
  dir.put('desk.json', deskExport({ due: '2026-12-02' }));
  const imported = dir.run('--import-desk', 'desk.json');
  assert.equal(imported.status, 0, imported.stderr);
  const ledger = JSON.parse(imported.stdout);
  assert.equal(ledger.commitments[0].dueEvidenceId, null);
  dir.put('ledger.json', ledger);
  const result = dir.run('ledger.json');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /warn.*due/i);
  ledger.commitments[0].due = '2026-12-03';
  dir.put('ledger.json', ledger);
  assert.equal(dir.run('ledger.json').status, 1);
  ledger.commitments[0].due = '2026-12-02';
  ledger.deskSources[0].text += ' ';
  dir.put('ledger.json', ledger);
  assert.equal(dir.run('ledger.json').status, 1);
});

test('an ambiguous overlap across Desk exports leaves the existing Ledger intact', t => {
  const dir = workspace(t);
  dir.put('first.json', deskExport());
  const first = dir.run('--import-desk', 'first.json');
  assert.equal(first.status, 0, first.stderr);
  const second = deskExport({ due: '2026-12-04', history: [
    { label: 'Nov 24, 2026 · Dana', quote: "I'll send the rollout plan Friday.", effect: 'Possible separate rollout.' },
  ] });
  dir.put('second.json', second);
  dir.put('current.json', first.stdout);
  const outcome = dir.run('--import-desk', 'second.json', '--existing', 'current.json');
  assert.match(outcome.stderr, /match|overlap|ambigu/i);
  if (outcome.status === 0) {
    assert.deepEqual(JSON.parse(outcome.stdout).commitments, JSON.parse(first.stdout).commitments);
  } else {
    assert.equal(outcome.status, 1);
    assert.equal(outcome.stdout, '');
  }
});

test('unknown fields survive an update and serialization at every level without numeric rounding', t => {
  const input = JSON.stringify({
    ...sample,
    authorityFuture: { enabled: false, array: [null, 'x', { value: 'BIGINT_PLACEHOLDER' }] },
  }).replace('"BIGINT_PLACEHOLDER"', '900719925474099312345678901')
    .replace('"owner":"Dana"', '"owner":"Dana","partyFuture":{"amount":-0,"ratio":1.234567890123456789e-200}')
    .replace('"id":"acme-h1"', '"id":"acme-h1","newHistoryField":[true,{"precision":1e999}]');
  const list = parseLedgerJson(input);
  list.commitments[0].questions.push('Can you share the final plan?');
  const encoded = stringifyLedgerJson(list);
  assert.match(encoded, /900719925474099312345678901/);
  assert.match(encoded, /1\.234567890123456789e-200/);
  assert.match(encoded, /1e999/);
  assert.match(encoded, /"amount"\s*:\s*-0(?=\s*[,}])/);
  const plain = JSON.parse(encoded);
  assert.deepEqual(plain.authorityFuture.array.slice(0, 2), [null, 'x']);
  assert.equal(plain.commitments[0].newHistoryField, undefined);
  assert.deepEqual(plain.commitments[0].history[0].newHistoryField, [true, { precision: Infinity }]);
  assert.deepEqual(plain.commitments[0].questions, [
    ...sample.commitments[0].questions,
    'Can you share the final plan?',
  ]);
  verify(t, encoded);
});

test('appending a distinct Desk export leaves existing extension fields intact in stdout', t => {
  const dir = workspace(t);
  const original = structuredClone(sample);
  original.future = { serial: 'LARGE_NUMBER', permission: { granted: false } };
  const currentText = JSON.stringify(original).replace('"LARGE_NUMBER"', '900719925474099312345678901');
  dir.put('current.json', currentText);
  dir.put('desk.json', deskExport({
    owner: 'Casey', title: 'Publish the fictional recap', due: null,
    history: [{ label: 'Casey', quote: "I'll publish the fictional recap.", effect: 'Agreed.' }],
  }));
  const result = dir.run('--import-desk', 'desk.json', '--existing', 'current.json');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /900719925474099312345678901/);
  const ledger = JSON.parse(result.stdout);
  assert.deepEqual(ledger.future.permission, { granted: false });
  assert.deepEqual(ledger.commitments.slice(0, -1), sample.commitments);
  assert.equal(ledger.commitments.at(-1).owner, 'Casey');
});

test('data failures return 1, unreadable files and bad arguments return 2, and no call writes files', t => {
  const dir = workspace(t);
  dir.put('duplicate.json', '{"format":"commitment-ledger","version":1,"commitments":[],"future":{"x":0,"\\u0078":1}}');
  dir.put('bad.json', '{this is not JSON');
  dir.put('wrong-format.json', { ...sample, format: 'unsupported' });
  dir.put('bad-desk.json', deskExport({ owner: 'x'.repeat(81) }));
  dir.put('huge-desk.json', JSON.stringify({ ...deskExport(), extension: 'é'.repeat(120001) }));
  assert.equal(dir.run('duplicate.json').status, 1);
  assert.equal(dir.run('bad.json').status, 1);
  assert.equal(dir.run('wrong-format.json').status, 1);
  for (const name of ['bad-desk.json', 'huge-desk.json']) {
    const malformedImport = dir.run('--import-desk', name);
    assert.equal(malformedImport.status, 1);
    assert.equal(malformedImport.stdout, '');
  }
  dir.put('null-existing.json', 'null');
  dir.put('desk.json', deskExport());
  const invalidExisting = dir.run('--import-desk', 'desk.json', '--existing', 'null-existing.json');
  assert.equal(invalidExisting.status, 1, invalidExisting.stderr);
  assert.equal(invalidExisting.stdout, '');
  const invalidOrigin = structuredClone(sample);
  invalidOrigin.commitments[0].deskSourceHash = { toString: null, valueOf: null };
  invalidOrigin.commitments[0].deskRowIndex = { toString: null, valueOf: null };
  dir.put('invalid-origin.json', invalidOrigin);
  const invalid = dir.run('invalid-origin.json');
  assert.equal(invalid.status, 1, invalid.stderr);
  assert.match(invalid.stderr, /acme-rollout-plan.*deskSourceHash/i);
  assert.equal(dir.run('missing.json').status, 2);
  assert.equal(dir.run('--import-desk', 'missing.json').status, 2);
  assert.equal(dir.run().status, 2);
  assert.equal(dir.run('bad.json', '--unrecognized').status, 2);
});

function verifySourceProof(t, ledger, code, changeSources = () => {}) {
  const dir = workspace(t);
  const sources = ledger.commitments.flatMap(row => row.history.map(entry => ({
    id: entry.sourceId,
    text: entry.quote,
    date: entry.sourceDate,
    speaker: entry.speaker,
  })));
  const proof = sources.find(source => source.id === 'source-fallback-proof');
  changeSources(proof, sources);
  dir.put('list.json', ledger);
  dir.put('notes.json', { sources });
  const result = dir.run('list.json', '--sources', 'notes.json');
  assert.equal(result.status, code, result.stderr);
  if (code === 1) {
    assert.match(result.stderr, /acme-rollout-plan.*(?:completion|history)/i);
  }
  return result;
}

function fallbackLedger(quote, date = '2026-11-24', speaker = 'Dana') {
  const ledger = completedWith(evidence('fallback-proof', quote, date, speaker));
  ledger.commitments[0].completion.confirmedBy = speaker;
  return ledger;
}

test('source-backed proof accepts the required exact alternative delivery statements', t => {
  for (const quote of [
    'Dana emailed Acme the rollout plan on Monday.',
    'Dana got the rollout plan over to Acme Monday morning.',
    'Acme has the rollout plan.',
  ]) {
    const ledger = fallbackLedger(quote);
    verify(t, ledger, 1, /acme-rollout-plan.*completion/i);
    verifySourceProof(t, ledger, 0);
  }
});

test('source-backed proof recognizes a named recipient-side speaker, a final item, and a possessive destination', t => {
  verifySourceProof(t, fallbackLedger('Acme got the rollout plan from Dana.', '2026-11-24', 'Alex at Acme'), 0);
  verifySourceProof(t, fallbackLedger("Acme's inbox got the final rollout plan on Monday."), 0);

  const attached = fallbackLedger('I attached the budget to an email that was sent to Acme on Monday.');
  const attachmentRow = attached.commitments[0];
  attachmentRow.title = 'Send the budget';
  attachmentRow.due = null;
  attachmentRow.dueEvidenceId = null;
  attachmentRow.history[0].quote = "I'll send the budget.";
  verifySourceProof(t, attached, 0);

  const ownerOnly = fallbackLedger('Acme has the rollout plan.', '2026-11-24', 'Alex at Acme');
  ownerOnly.commitments[0].completion.proofType = 'owner_confirmation';
  verifySourceProof(t, ownerOnly, 1);
});

test('source-backed receipt uses one exact sentence and ignores unrelated surrounding sentences', t => {
  const receipt = 'Acme has the rollout plan.';
  const full = receipt + " Dana attached it to Monday's email.";
  verifySourceProof(t, fallbackLedger(full), 1);
  verifySourceProof(t, fallbackLedger(receipt), 0, source => { source.text = full; });
  for (const changed of [
    full + ' Dana also emailed the rollout plan to Beta.',
    receipt + " Dana attached it to Monday's email to Beta.",
    receipt + " Petra attached it to Monday's email.",
    receipt + " Dana attached it to tomorrow's email.",
  ]) {
    verifySourceProof(t, fallbackLedger(receipt), 0, source => { source.text = changed; });
  }
  for (const changed of ['Maybe ' + full, 'Dana claims that ' + full]) {
    verifySourceProof(t, fallbackLedger(receipt), 1, source => { source.text = changed; });
  }
});

test('source-backed delivery words qualify without a sentence template and still require one agreed destination', t => {
  for (const quote of [
    "Dana's Monday email to Acme included the final rollout plan.",
    "The rollout plan landed in Acme's inbox on Monday, courtesy of Dana.",
    'The rollout plan went out to Acme on Monday.',
    'The rollout plan arrived at Acme on Monday.',
    'Dana emailed the client the rollout plan on Monday.',
    'Petra emailed Acme the rollout plan on Monday.',
    'Acme got the rollout plan from Petra.',
  ]) {
    verifySourceProof(t, fallbackLedger(quote), 0);
  }

  for (const quote of [
    'Dana emailed Beta the rollout plan on Monday.',
    'Dana emailed Acme and Beta the rollout plan.',
    'Dana emailed the Acme team and Beta the rollout plan.',
    'Dana emailed the rollout plan to an internal reviewer.',
    'Dana emailed Acme a draft of the rollout plan.',
    'Dana emailed Acme the rollout plan for review.',
    'Dana emailed Acme a review copy of the rollout plan.',
    'Dana emailed Acme the rollout schedule.',
    'Dana attached the rollout plan to an email addressed to Acme.',
    'Dana emailed Acme the rollout plan on 2026-11-25.',
  ]) {
    verifySourceProof(t, fallbackLedger(quote), 1);
  }
});

test('source-backed proof rejects future, negated, and questioning language', t => {
  for (const quote of [
    'Dana will email Acme the rollout plan.',
    "Dana'll email Acme the rollout plan.",
    'Dana is going to email Acme the rollout plan.',
    'Dana plans to email Acme the rollout plan.',
    'Dana is about to email Acme the rollout plan.',
    'Dana emailed Acme the rollout plan tomorrow.',
    'Dana emailed Acme the rollout plan later.',
    'Dana should email Acme the rollout plan.',
    'Dana would email Acme the rollout plan.',
    'Dana could email Acme the rollout plan.',
    'I hope to email Acme the rollout plan.',
    'I will try to email Acme the rollout plan.',
    "Dana hasn't emailed Acme the rollout plan.",
    'Dana did not email Acme the rollout plan.',
    'Dana emailed Acme the rollout plan on Monday?',
    'Dana emailed Acme the rollout plan on Monday. I hope they got it.',
  ]) {
    verifySourceProof(t, fallbackLedger(quote), 1);
  }
});

test('source-backed proof requires matching date, named speaker, exact source quote and promise chronology', t => {
  const quote = 'Dana emailed Acme the rollout plan on Monday.';
  verifySourceProof(t, fallbackLedger(quote, null), 1);
  verifySourceProof(t, fallbackLedger(quote, '2026-11-13'), 1);
  verifySourceProof(t, fallbackLedger(quote, '2026-11-24', null), 1);
  verifySourceProof(t, fallbackLedger(quote, '2026-11-24', 'Someone at Acme'), 1);
  for (const mutate of [
    source => { delete source.date; },
    source => { delete source.speaker; },
    source => { source.speaker = 'Alex at Acme'; },
    source => { source.date = '2026-11-25'; },
    source => { source.text = 'Dana emailed Acme the Rollout plan on Monday.'; },
  ]) {
    verifySourceProof(t, fallbackLedger(quote), 1, mutate);
  }
  const undatedPromise = fallbackLedger(quote);
  undatedPromise.commitments[0].history[0].sourceDate = null;
  undatedPromise.commitments[0].due = null;
  undatedPromise.commitments[0].dueEvidenceId = null;
  verifySourceProof(t, undatedPromise, 1);
  verifySourceProof(t, fallbackLedger('Dana emailed Acme the rollout plan on 2026-11-15.'), 1);
});

test('existing recipient and no-recipient proof do not need the fallback source file', t => {
  verify(t, completedWith(weekTwo));
  const record = fallbackLedger('Dana updated the internal checklist.');
  const row = record.commitments[0];
  row.title = 'Update the internal checklist';
  row.due = null;
  row.dueEvidenceId = null;
  row.intendedRecipient = { kind: 'none', name: null, party: null };
  row.completion = { ...row.completion, proofType: 'owner_confirmation', recipient: null };
  verify(t, record);
});

test('later scoped denials dispute source-backed sender and recipient proof', t => {
  for (const [proof, denial, speaker] of [
    ['Dana emailed Acme the rollout plan on Monday.', 'Dana did not email the rollout plan to Acme.', 'Dana'],
    ['Acme has the rollout plan.', 'Acme does not have the rollout plan.', 'Alex at Acme'],
  ]) {
    const ledger = fallbackLedger(proof);
    const row = ledger.commitments[0];
    row.history.splice(row.history.length - 1, 0, evidence('later-denial', denial, '2026-11-25', speaker));
    const rejected = verifySourceProof(t, ledger, 1);
    assert.match(rejected.stderr, /later dated quote disputes this delivery/i);
    row.status = 'Unresolved';
    row.completion = null;
    verifySourceProof(t, ledger, 0);
  }
});

test('source-backed proof survives earlier denials, a different item or recipient, and an unapproved source', t => {
  const ledger = fallbackLedger('Dana emailed Acme the rollout plan on Monday.');
  const row = ledger.commitments[0];
  row.history.push(
    evidence('earlier-denial', 'Dana did not email the rollout plan to Acme.', '2026-11-22'),
    evidence('wrong-recipient-denial', 'Dana did not email the rollout plan to Beta.', '2026-11-25'),
    evidence('wrong-item-denial', 'Dana did not email the schedule to Acme.', '2026-11-25'),
    evidence('unapproved-denial', 'Acme does not have the rollout plan.', '2026-11-25', 'Petra at Beta'),
  );
  verifySourceProof(t, ledger, 0);
});

test('source flags apply the later denial gate to proof accepted by the legacy checker', t => {
  const ledger = completedWith(weekTwo);
  ledger.commitments[0].history.push(
    evidence('fallback-only-denial', 'Acme does not have the rollout plan.', '2026-11-25', 'Alex at Acme'),
  );
  verify(t, ledger);
  verifySourceProof(t, ledger, 1);
});

function noteFiles(t, ledger = completedWith(weekTwo)) {
  const dir = workspace(t);
  const sources = ledger.commitments.flatMap(row => row.history.map(entry => ({
    id: entry.sourceId, date: entry.sourceDate, speaker: entry.speaker, text: entry.quote,
  })));
  dir.put('list.json', ledger);
  dir.put('original.txt', sources.slice(0, -2).map(source => source.text).join('\n'));
  dir.put('update.md', sources.slice(-2).map(source => source.text).join('\n'));
  dir.put('sources.json', { sources });
  return { dir, sources };
}

test('original note files reject a history quote missing from every individual file', t => {
  const { dir, sources } = noteFiles(t);
  const delivery = sources.findIndex(source => source.id === weekTwo.sourceId);
  dir.put('original.txt', [...sources.slice(0, delivery).map(source => source.text), 'Dana sent '].join('\n'));
  dir.put('update.md', ['the rollout plan to the client Monday morning.', ...sources.slice(delivery + 1).map(source => source.text)].join('\n'));
  const result = dir.run('list.json', '--notes', 'original.txt', 'update.md');
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /acme-rollout-plan history\[3\]\.quote:.*Dana sent the rollout plan to the client Monday morning\./);
});

test('original note files reject invented source text, including an unlinked source', t => {
  const { dir, sources } = noteFiles(t);
  sources[0].text += ' This sentence was added.';
  sources.push({ id: 'unlinked', text: 'This whole note was invented.' });
  dir.put('sources.json', { sources });
  const result = dir.run('list.json', '--sources', 'sources.json', '--notes', 'original.txt', 'update.md');
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /acme-rollout-plan source "acme-meeting-2026-11-16" text:.*This sentence was added\./);
  assert.match(result.stderr, /sources source "unlinked" text:.*This whole note was invented\./);
  assert.doesNotMatch(result.stderr, /history\[/);
});

test('original note files collectively validate the exact history and source text', t => {
  const { dir, sources } = noteFiles(t);
  const dateChange = 'Monday works for us instead.';
  dir.put('original.txt', sources.slice(0, -2).map(source =>
    source.text === dateChange ? 'Alex at Acme: ' + source.text : source.text).join('\n'));
  dir.put('update.md', sources.slice(-2).map(source =>
    source.id === weekTwo.sourceId ? 'Dana: ' + source.text : source.text).join('\n'));
  for (const args of [
    ['--notes', 'original.txt', 'update.md'],
    ['--sources', 'sources.json', '--notes', 'original.txt', 'update.md'],
    ['--notes', 'original.txt', 'update.md', '--sources', 'sources.json'],
  ]) {
    const result = dir.run('list.json', ...args);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, '');
  }
});

test('omitting --notes preserves both legacy validation paths', t => {
  const { dir, sources } = noteFiles(t);
  dir.put('original.txt', 'Unrelated note.');
  dir.put('update.md', 'No delivery was recorded.');
  sources.push({ id: 'unlinked', text: 'A source with no associated history.' });
  dir.put('sources.json', { sources });
  assert.equal(dir.run('list.json').status, 0);
  assert.equal(dir.run('list.json', '--sources', 'sources.json').status, 0);
});

test('an unreadable note or a missing note argument exits 2', t => {
  const { dir } = noteFiles(t);
  const result = dir.run('list.json', '--notes', 'original.txt', 'missing.md');
  assert.equal(result.status, 2, result.stderr);
  assert.match(result.stderr, /Note file "missing\.md": Could not read/);
  assert.equal(dir.run('list.json', '--notes').status, 2);
});

function withSources(t, ledger, code = 0, diagnostic, changeSources = () => {}) {
  const dir = workspace(t);
  const sources = ledger.commitments.flatMap(row => row.history.map(entry => ({
    id: entry.sourceId, date: entry.sourceDate, speaker: entry.speaker, text: entry.quote,
  })));
  changeSources(sources);
  dir.put('list.json', ledger);
  dir.put('sources.json', { sources });
  const result = dir.run('list.json', '--sources', 'sources.json');
  assert.equal(result.status, code, result.stderr);
  if (diagnostic) assert.match(result.stderr, diagnostic);
  return { dir, sources };
}

test('sourced delivery accepts the kiln layout proof sentence with an unrelated photo sentence', t => {
  const proof = evidence('kiln-delivery', 'Vesa Rill emailed Porcelain Reach the kiln layout on Tuesday.',
    '2027-02-03', 'Vesa Rill');
  const ledger = completedWith(proof, 'Porcelain Reach');
  const row = ledger.commitments[0];
  row.owner = 'Vesa Rill';
  row.title = 'Send the kiln layout';
  row.intendedRecipient.name = 'Porcelain Reach';
  row.due = '2027-02-02';
  row.dueEvidenceId = 'kiln-promise';
  row.completion.confirmedBy = 'Vesa Rill';
  row.history = [
    evidence('kiln-promise', "I'll send the kiln layout to Porcelain Reach on February 2, 2027.",
      '2027-02-01', 'Vesa Rill'),
    proof,
  ];
  const note = proof.quote + ' The photo was a separate email.';
  const { dir, sources } = withSources(t, ledger, 0, undefined, sources => {
    sources.find(source => source.id === proof.sourceId).text = note;
  });
  dir.put('promise.txt', row.history[0].quote);
  dir.put('layout.txt', 'Source ID: source-kiln-delivery\nDate: 2027-02-03\nSpeaker: Vesa Rill\n\n' + note);
  dir.put('other.txt', sources.at(-1).text);
  for (const args of [
    ['--notes', 'promise.txt', 'layout.txt', 'other.txt'],
    ['--sources', 'sources.json', '--notes', 'promise.txt', 'layout.txt', 'other.txt'],
  ]) assert.equal(dir.run('list.json', ...args).status, 0);
  dir.put('layout.txt', 'Source ID: source-kiln-delivery\nDate: 2027-02-01\nSpeaker: Other Person\n\n' + note);
  assert.equal(dir.run('list.json', '--notes', 'promise.txt', 'layout.txt', 'other.txt').status, 1);
  for (const quote of [
    'Vesa Rill emailed Porcelain Reach the cover sheet for the kiln layout.',
    'Vesa Rill emailed beta the kiln layout while Porcelain Reach watched.',
    'Vesa Rill emailed beta the kiln layout intended for Porcelain Reach.',
  ]) {
    row.history[1] = { ...proof, quote };
    withSources(t, ledger, 1, /completion/);
  }
  row.history[1] = { ...proof, quote: 'Vesa Rill emailed Porcelain Reach the kiln layout while Dana watched.' };
  withSources(t, ledger);
  row.status = 'Cancelled';
  row.completion = null;
  row.cancellationEvidenceId = proof.id;
  row.history[1] = { ...proof, quote: 'We cancelled the kiln layout reminder.', speaker: 'Pat at Porcelain Reach' };
  withSources(t, ledger, 1, /cancellationEvidenceId/);
});

test('source gates reject misleading, competing, vague, or unrelated delivery evidence', t => {
  for (const quote of [
    'Dana emailed Acme about the rollout plan.',
    'Dana emailed Acme; the rollout plan will follow.',
    'Acme asked for the rollout plan.',
    'Dana emailed the rollout plan draft to Acme.',
    'Dana emailed the rollout plan regarding Acme.',
    'Dana probably emailed Acme the rollout plan.',
    'I think Dana emailed Acme the rollout plan.',
    'Dana no longer sent the rollout plan to Acme.',
    'Dana emailed Acme the rollout plan next week.',
    'Dana emailed Acme the rollout plan and the schedule.',
    'Dana emailed the rollout plan to acme and beta.',
    'Dana emailed the rollout plan to beta while Acme watched.',
    'Dana has the rollout plan for Acme.',
    'Dana received the rollout plan from Acme.',
    'Dana got the rollout plan from the client.',
    'The rollout plan arrived from Acme.',
  ]) verifySourceProof(t, fallbackLedger(quote), 1);
  verifySourceProof(t, fallbackLedger('Acme received the rollout plan from Dana.'), 0);
  verifySourceProof(t, fallbackLedger('Dana emailed Acme the rollout plan.', '2026-11-24', 'Petra at Beta'), 1);
  const ambiguousClient = fallbackLedger('Dana emailed the client the rollout plan.');
  ambiguousClient.commitments[1].intendedRecipient = { kind: 'recipient', name: 'Beta', party: 'client', basis: 'caller' };
  verifySourceProof(t, ambiguousClient, 1);
});

test('a scoped contradiction in the same note or a later recipient denial keeps the delivery unsettled', t => {
  const proof = 'Dana emailed Acme the rollout plan on Monday.';
  const dispute = 'Actually it bounced.';
  for (const extra of [dispute, 'The weather was sunny. ' + dispute]) {
    const ledger = fallbackLedger(proof);
    const result = verifySourceProof(t, ledger, 1, source => { source.text += ' ' + extra; });
    assert.match(result.stderr, /Unresolved.*Actually it bounced/);
    const row = ledger.commitments[0];
    row.status = 'Unresolved';
    row.completion = null;
    row.questions = ['Which dated quote confirms Acme received the rollout plan?'];
    row.history.push({ ...row.history.at(-1), id: 'bounce', quote: dispute });
    withSources(t, ledger, 0, undefined, sources => {
      const index = sources.findIndex(source => source.text === dispute);
      sources.splice(index, 1);
      sources.find(source => source.text === proof).text += ' ' + extra;
    });
    assert.equal(row.history.at(-2).quote, proof);
  }

  for (const unrelated of [
    'Dana did not email the rollout plan to Beta.',
    'Beta never received the rollout plan.',
    'The weather was sunny. beta never received the rollout plan.',
    "Beta hasn't received the rollout plan.",
  ]) verifySourceProof(t, fallbackLedger(proof), 0, source => { source.text += ' ' + unrelated; });
  for (const relevant of ['Acme never received the rollout plan.', 'The rollout plan was never received.']) {
    verifySourceProof(t, fallbackLedger(proof), 1, source => { source.text += ' ' + relevant; });
  }
  for (const [text, expected] of [
    ['We never received the rollout plan.', 1],
    ['Acme never received the rollout plan.', 1],
    ['Beta never received the rollout plan.', 0],
  ]) {
    verifySourceProof(t, fallbackLedger(proof), expected, (_source, sources) => {
      sources.push({ id: 'external-denial', date: '2026-11-25', speaker: 'Alex at Acme', text });
    });
  }
});

function changedDue(quote, date = '2026-11-24', speaker = 'Alex at Acme', due = '2026-11-28') {
  const entry = evidence('new-due', quote, date, speaker);
  const ledger = openWith(entry);
  const row = ledger.commitments[0];
  row.due = due;
  row.dueEvidenceId = entry.id;
  return ledger;
}

test('the held-out torque chart deadline can use either exact agreement sentence', t => {
  const first = evidence('held-date-start', "I'll send the torque chart to Mossglass Transit by February 5, 2027.",
    '2027-02-01', 'Petal Myre');
  const approved = [
    evidence('held-date-revision', 'We agree to move the torque chart deadline to February 9, 2027.',
      '2027-02-02', 'Flint at Mossglass Transit'),
    evidence('held-date-agreement', 'February 9, 2027 is agreed for the torque chart.',
      '2027-02-02', 'Petal Myre'),
  ];
  const ledger = structuredClone(sample);
  const row = ledger.commitments[0];
  row.owner = 'Petal Myre';
  row.title = 'Send the torque chart';
  row.intendedRecipient.name = 'Mossglass Transit';
  row.due = '2027-02-09';
  row.history = [first, ...approved];
  for (const proof of approved) {
    row.dueEvidenceId = proof.id;
    verify(t, ledger, 1, /due/);
    withSources(t, ledger, 0, undefined, sources => {
      sources.find(source => source.id === approved[0].sourceId).text = 'February 5 overlaps our audit. ' + approved[0].quote;
    });
  }
  assert.equal(row.history[0].quote, first.quote);
});

test('sourced deadline changes require a real date, an eligible source, the item, and agreement', t => {
  withSources(t, changedDue('We confirmed Saturday for the rollout plan.'));
  const bad = [
    ['We confirmed Saturday for the rollout plan.', null],
    ['We confirmed Saturday for the rollout plan.', '2026-11-24', 'Someone at Acme'],
    ['We confirmed Saturday for the rollout plan.', '2026-11-24', 'Petra at Beta'],
    ['We confirmed Saturday for the schedule.'],
    ['Saturday is an option for the rollout plan.'],
    ['We confirmed next Saturday for the rollout plan.'],
    ['We confirmed November 31, 2026 for the rollout plan.'],
    ['We confirmed receipt of the rollout plan on November 28, 2026.'],
    ['We may agree to move the rollout plan to November 28, 2026?'],
    ['We could move the rollout plan to November 28, 2026.'],
    ['We confirmed tomorrow for the rollout plan.'],
  ];
  for (const args of bad) withSources(t, changedDue(...args), 1, /dueEvidenceId/);
  withSources(t, changedDue('We confirmed Saturday for the rollout plan.'), 1, /dueEvidenceId/, sources => {
    sources.find(source => source.id === 'source-new-due').text = 'We confirmed Friday for the rollout plan.';
  });
});

test('an older date agreement cannot displace a newer one and same-day disagreements stay Unresolved', t => {
  const ledger = changedDue('We confirmed Saturday for the rollout plan.');
  const row = ledger.commitments[0];
  row.history.push(
    evidence('earlier-sourced', 'We agree to move the rollout plan to Wednesday.', '2026-11-23', 'Dana'),
    evidence('earlier-legacy', 'Wednesday works for us instead.', '2026-11-23', 'Alex at Acme'),
  );
  withSources(t, ledger);
  row.history.push(evidence('conflicting-same-day', 'We agree to move the rollout plan to Friday.', '2026-11-24', 'Dana'));
  withSources(t, ledger, 1, /Conflicting dates/);
  row.status = 'Unresolved';
  row.due = null;
  row.dueEvidenceId = null;
  row.questions = ['Which date did both parties agree to?'];
  withSources(t, ledger);
});

function cancelled(quote, date = '2026-11-24', speaker = 'Alex at Acme') {
  const entry = evidence('cancellation', quote, date, speaker);
  const ledger = openWith(entry);
  const row = ledger.commitments[0];
  row.status = 'Cancelled';
  row.cancellationEvidenceId = entry.id;
  return ledger;
}

test('recipient cancellation is dated and linked to the original quote without removing history', t => {
  for (const quote of [
    "Let's cancel the rollout plan.",
    'We cancelled the rollout plan.',
    'Drop the rollout plan.',
    'We no longer need the rollout plan.',
    'We called off the rollout plan.',
    'Never mind the rollout plan.',
  ]) {
    const ledger = cancelled(quote);
    const row = ledger.commitments[0];
    withSources(t, ledger);
    verify(t, ledger, 1, /cancellationEvidenceId/);
    assert.equal(row.completion, null);
    assert.deepEqual(row.history.slice(0, -1), sample.commitments[0].history);
    assert.equal(row.history.at(-1).quote, quote);
  }
});

test('invalid and owner-only cancellation do not close the row', t => {
  for (const args of [
    ['Cancel the rollout plan.', null],
    ['Cancel the rollout plan.', '2026-11-24', 'Dana'],
    ['Cancel the rollout plan.', '2026-11-24', 'Someone at Acme'],
    ['Cancel the rollout plan.', '2026-11-24', 'Petra at Beta'],
    ['Maybe cancel the rollout plan.'],
    ['Cancel the rollout plan?'],
    ['We called off the workshop before the rollout plan.'],
    ['We called off the workshop for the rollout plan.'],
    ['Drop the rollout plan at our office.'],
    ['Cancel the rollout schedule.'],
    ['The rollout plan stays on the list.'],
  ]) withSources(t, cancelled(...args), 1, /cancellationEvidenceId/);
  withSources(t, cancelled('Cancel the rollout plan.'), 1, /cancellationEvidenceId/, sources => {
    sources.find(source => source.id === 'source-cancellation').text = 'The rollout plan stays on the list.';
  });

  const ledger = cancelled('Cancel the rollout plan.', '2026-11-24', 'Dana');
  const row = ledger.commitments[0];
  row.status = 'Open';
  row.questions = ['Does Acme agree to cancel the rollout plan?'];
  delete row.cancellationEvidenceId;
  withSources(t, ledger);
});

function speakerNotes(t, ledger = completedWith(weekTwo)) {
  const { dir, sources } = noteFiles(t, ledger);
  const quote = 'Monday works for us instead.';
  dir.put('original.txt', sources.slice(0, -2).map(source =>
    source.text === quote ? 'Alex at Acme: ' + quote : source.text).join('\n'));
  dir.put('other.txt', sources.at(-1).text);
  return { dir, sources };
}

test('an original note attributes the exact delivery sentence through a speaker line or an email header', t => {
  const { dir, sources } = speakerNotes(t);
  const check = (...args) => dir.run('list.json', ...args, '--notes', 'original.txt', 'update.md', 'other.txt');
  for (const note of [
    'Source ID: ' + weekTwo.sourceId + '\nLabel: Delivery update\nDate: 2026-11-24\nSpeaker: Dana\n\n' + weekTwo.quote,
    'Dana: ' + weekTwo.quote,
    'Dana:' + weekTwo.quote,
    'From: Dana <dana@example.test>\nSubject: Rollout\nDate: 2026-11-24\n\n' + weekTwo.quote,
    'From: "Dana" <dana@example.test>\n\n' + weekTwo.quote,
    'From: Dana\n <dana@example.test>\n\n' + weekTwo.quote,
    'From: Dana\n\n' + weekTwo.quote,
    'Speaker: Pat\n\nDana: ' + weekTwo.quote + '\nPat: The other note is about a different meeting.',
  ]) {
    dir.put('update.md', note);
    assert.equal(check().status, 0, note);
    assert.equal(check('--sources', 'sources.json').status, 0, note);
  }

  const labeled = 'Dana: ' + weekTwo.quote;
  dir.put('update.md', labeled);
  sources.find(source => source.id === weekTwo.sourceId).text = labeled;
  dir.put('sources.json', { sources });
  const result = check('--sources', 'sources.json');
  assert.equal(result.status, 0, result.stderr);
});

test('the same unlabeled delivery quote fails and neither a manifest nor a mentioned actor supplies its speaker', t => {
  const { dir } = speakerNotes(t);
  const diagnostic = /completion\.evidenceId.*Who said it and when\?.*Open/;
  dir.put('update.md', weekTwo.quote);
  assert.equal(dir.run('list.json').status, 0);
  assert.equal(dir.run('list.json', '--sources', 'sources.json').status, 0);
  const args = ['--notes', 'original.txt', 'update.md', 'other.txt'];
  for (const provided of [[], ['--sources', 'sources.json']]) {
    const result = dir.run('list.json', ...provided, ...args);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, diagnostic);
  }

  for (const note of [
    'Pat: ' + weekTwo.quote,
    'Speaker: Dana\n\nPat: ' + weekTwo.quote,
    'Speaker: Dana\n\nPat: Different call.\n' + weekTwo.quote,
    'Dana: A different note.\n' + weekTwo.quote,
    'From: Pat <dana@example.test>\n\n' + weekTwo.quote,
    'From: dana@example.test\n\n' + weekTwo.quote,
    'From: <dana@example.test>\n\n' + weekTwo.quote,
    'From: Dana <dana@example.test>, Pat <pat@example.test>\n\n' + weekTwo.quote,
    'From: Dana <dana@example.test>\n , Pat <pat@example.test>\n\n' + weekTwo.quote,
    'Speaker: Dana\nSpeaker: Pat\n\n' + weekTwo.quote,
    'Speaker: Dana\n and Pat\n\n' + weekTwo.quote,
    'Date: 2026-11-24\nDate: 2026-11-25\nSpeaker: Dana\n\n' + weekTwo.quote,
    'Source ID: ' + weekTwo.sourceId + '\nSource ID: other\nSpeaker: Dana\n\n' + weekTwo.quote,
    'Dana and Pat: ' + weekTwo.quote,
    'Dana: ' + weekTwo.quote + '\nPat: ' + weekTwo.quote,
    'Date: 2026-11-25\nSpeaker: Dana\n\n' + weekTwo.quote,
  ]) {
    dir.put('update.md', note);
    const result = dir.run('list.json', ...args);
    assert.equal(result.status, 1, note);
    assert.match(result.stderr, diagnostic);
  }
});

test('same-note bounce remains a dispute when the proof sentence has a line speaker', t => {
  const { dir } = speakerNotes(t);
  dir.put('update.md', 'Dana: ' + weekTwo.quote + ' Actually it bounced.');
  const result = dir.run('list.json', '--notes', 'original.txt', 'update.md', 'other.txt');
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /conflicting or later dated quote.*Unresolved.*Actually it bounced\./);
});

test('original notes require the speaker of a deadline change and allow the established date to stand', t => {
  const ledger = structuredClone(sample);
  const { dir, sources } = noteFiles(t, ledger);
  const [initial, revision] = ledger.commitments[0].history;
  const original = [initial.quote, revision.quote].join('\n');
  dir.put('original.txt', original);
  const args = ['--notes', 'original.txt', 'update.md'];

  const rejected = dir.run('list.json', ...args);
  assert.equal(rejected.status, 1, rejected.stderr);
  assert.match(rejected.stderr, /dueEvidenceId.*Who said it and when\?.*previously established deadline/);
  assert.equal(dir.run('list.json', '--sources', 'sources.json').status, 0);

  const row = ledger.commitments[0];
  row.due = '2026-11-20';
  row.dueEvidenceId = initial.id;
  dir.put('list.json', ledger);
  const held = dir.run('list.json', ...args);
  assert.equal(held.status, 0, held.stderr);

  row.due = sample.commitments[0].due;
  row.dueEvidenceId = revision.id;
  dir.put('list.json', ledger);
  dir.put('original.txt', [initial.quote, 'Alex at Acme: ' + revision.quote].join('\n'));
  const attributed = dir.run('list.json', '--sources', 'sources.json', ...args);
  assert.equal(attributed.status, 0, attributed.stderr);
  assert.equal(sources[1].text, revision.quote);
});

test('a sourced-form date change also needs its own original-note attribution', t => {
  const quote = 'We confirmed Saturday for the rollout plan.';
  const ledger = changedDue(quote);
  const { dir } = speakerNotes(t, ledger);
  const args = ['--notes', 'original.txt', 'update.md', 'other.txt'];
  dir.put('update.md', quote);
  const rejected = dir.run('list.json', ...args);
  assert.equal(rejected.status, 1, rejected.stderr);
  assert.match(rejected.stderr, /dueEvidenceId.*Who said it and when\?/);
  assert.equal(dir.run('list.json', '--sources', 'sources.json').status, 0);

  const acceptedBefore = ledger.commitments[0].dueEvidenceId;
  ledger.commitments[0].due = sample.commitments[0].due;
  ledger.commitments[0].dueEvidenceId = sample.commitments[0].dueEvidenceId;
  dir.put('list.json', ledger);
  const retained = dir.run('list.json', '--sources', 'sources.json', ...args);
  assert.equal(retained.status, 0, retained.stderr);

  ledger.commitments[0].due = '2026-11-28';
  ledger.commitments[0].dueEvidenceId = acceptedBefore;
  dir.put('list.json', ledger);
  dir.put('update.md', 'From: Alex at Acme <alex@example.test>\n\n' + quote);
  const attributed = dir.run('list.json', '--sources', 'sources.json', ...args);
  assert.equal(attributed.status, 0, attributed.stderr);
});

test('an original note must attribute a cancellation to the same recipient-side speaker', t => {
  const quote = 'Cancel the rollout plan.';
  const ledger = cancelled(quote);
  const { dir } = speakerNotes(t, ledger);
  const args = ['--notes', 'original.txt', 'update.md', 'other.txt'];
  assert.equal(dir.run('list.json', '--sources', 'sources.json').status, 0);
  for (const note of [quote, 'Speaker: Alex at Acme\n\nPat: ' + quote]) {
    dir.put('update.md', note);
    const result = dir.run('list.json', '--sources', 'sources.json', ...args);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /cancellationEvidenceId.*Who said it and when\?.*Open/);
  }
  dir.put('update.md', 'Alex at Acme: ' + quote);
  const attributed = dir.run('list.json', '--sources', 'sources.json', ...args);
  assert.equal(attributed.status, 0, attributed.stderr);
});

test('reordering history cannot make an unlabeled later deadline into the initial date', t => {
  const initialQuote = "I'll send the torque chart to Mossglass Transit by February 5, 2027.";
  const update = evidence('later', 'The torque chart is due February 9, 2027.', '2027-02-02', 'Petal Myre');
  const ledger = structuredClone(sample);
  const row = ledger.commitments[0];
  row.owner = 'Petal Myre';
  row.title = 'Send the torque chart';
  row.intendedRecipient = { kind: 'recipient', name: 'Mossglass Transit', party: 'client',
    basis: 'source', evidenceId: 'earlier' };
  ledger.commitments = [row];

  const dir = workspace(t);
  dir.put('later.txt', 'Date: 2027-02-02\n\n' + update.quote);
  for (const sourceDate of ['2027-02-01', null]) {
    const first = evidence('earlier', initialQuote, sourceDate, 'Petal Myre');
    row.history = [update, first];
    row.due = '2027-02-09';
    row.dueEvidenceId = update.id;
    dir.put('list.json', ledger);
    dir.put('earlier.txt', (sourceDate ? 'Date: ' + sourceDate + '\n\n' : '') + first.quote);
    const args = ['--notes', 'later.txt', 'earlier.txt'];
    const rejected = dir.run('list.json', ...args);
    assert.equal(rejected.status, 1, rejected.stderr);
    assert.match(rejected.stderr, /dueEvidenceId.*Who said it and when\?.*previously established deadline/);

    row.due = '2027-02-05';
    row.dueEvidenceId = first.id;
    dir.put('list.json', ledger);
    const held = dir.run('list.json', ...args);
    assert.equal(held.status, 0, held.stderr);
  }
});

test('earlier delivery proof must name the speaker before it can establish a later confirmer', t => {
  const witness = 'Sven Fable';
  const ledger = fallbackLedger('Dana emailed Acme the rollout plan on Monday.', '2026-11-25', witness);
  const earlier = evidence('prior-receipt', 'Dana sent the rollout plan to Acme.', '2026-11-24', witness);
  ledger.commitments[0].history.splice(-1, 0, earlier);
  const { dir, sources } = withSources(t, ledger);
  const files = sources.map((source, index) => {
    const path = 'note-' + index + '.txt';
    const title = 'Source ID: ' + source.id + '\n';
    const date = source.date ? 'Date: ' + source.date + '\n' : '';
    const speaker = source.speaker ? 'Speaker: ' + source.speaker + '\n' : '';
    dir.put(path, title + date + speaker + '\n' + source.text);
    return path;
  });
  const earlierPath = files[sources.findIndex(source => source.id === earlier.sourceId)];
  const earlierHeader = 'Source ID: ' + earlier.sourceId + '\nDate: ' + earlier.sourceDate + '\n';
  const args = ['--notes', ...files];

  for (const header of ['', 'Speaker: Pat\n']) {
    dir.put(earlierPath, earlierHeader + header + '\n' + earlier.quote);
    assert.equal(dir.run('list.json', '--sources', 'sources.json').status, 0);
    for (const manifest of [[], ['--sources', 'sources.json']]) {
      const result = dir.run('list.json', ...manifest, ...args);
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, /completion\.evidenceId.*Keep the promise Open/);
    }
  }

  dir.put(earlierPath, earlierHeader + 'Speaker: ' + witness + '\n\n' + earlier.quote);
  for (const manifest of [[], ['--sources', 'sources.json']]) {
    const result = dir.run('list.json', ...manifest, ...args);
    assert.equal(result.status, 0, result.stderr);
  }
});

test('direct receipt and sharing or uploading the promised item prove delivery', t => {
  for (const [quote, speaker] of [
    ['Acme has the rollout plan.', 'Alex at Acme'],
    ['Acme has received the rollout plan.', 'Alex at Acme'],
    ['Dana has delivered the rollout plan to Acme.', 'Dana'],
    ['Acme got the rollout plan from Dana.', 'Alex at Acme'],
    ['Dana got the rollout plan over to Acme.', 'Dana'],
    ['Dana shared the rollout plan with Acme.', 'Dana'],
    ['Dana uploaded the rollout plan to Acme.', 'Dana'],
    ["I uploaded the rollout plan to Acme's portal.", 'Dana'],
    ['The rollout plan was shared with Acme.', 'Dana'],
    ["The rollout plan was uploaded to Acme's portal.", 'Dana'],
  ]) verifySourceProof(t, fallbackLedger(quote, '2026-11-24', speaker), 0);
  verify(t, fallbackLedger('Dana uploaded the rollout plan to Acme.'));
  verify(t, fallbackLedger("The rollout plan was uploaded to Acme's portal."));
});

test('questions and comments are not receipt of the promised item', t => {
  for (const quote of [
    'Acme has questions about the rollout plan.',
    'Acme has questions on how Dana sent the rollout plan.',
    'Acme has delivered the rollout plan.',
    'Acme has received comments on the rollout plan.',
    'Acme got comments on the rollout plan.',
    'Acme has notes on the rollout plan.',
    'Dana got comments on the rollout plan over to Acme.',
    'Acme got comments on the rollout plan shared by Dana.',
    'Dana uploaded the rollout plan while Acme was on the call.',
    'Dana shared the rollout plan while Acme was on the call.',
  ]) {
    const ledger = fallbackLedger(quote, '2026-11-24', 'Alex at Acme');
    verifySourceProof(t, ledger, 1);
    const row = ledger.commitments[0];
    row.status = 'Open';
    row.completion = null;
    row.questions = ['Did Acme receive the rollout plan itself?'];
    verifySourceProof(t, ledger, 0);
  }
});

function weekdayDeadline(noteDate, quote, due = null) {
  const ledger = structuredClone(sample);
  const row = ledger.commitments[0];
  row.history = [evidence('weekday-promise', quote, noteDate)];
  row.due = due;
  row.dueEvidenceId = due ? row.history[0].id : null;
  row.questions = due ? [] : ['Which week did Dana mean by Friday?'];
  return ledger;
}

test('a matching bare weekday keeps the quote and asks about the week', t => {
  const quote = "I'll send the rollout plan Friday.";
  const ledger = weekdayDeadline('2026-11-20', quote);
  verify(t, ledger);
  withSources(t, ledger);
  assert.equal(ledger.commitments[0].history[0].quote, quote);
  withSources(t, weekdayDeadline('2026-11-19', quote, '2026-11-20'));
  withSources(t, weekdayDeadline('2026-11-20', "I'll send the rollout plan today.", '2026-11-20'));
  withSources(t, weekdayDeadline('2026-11-20', "I'll send the rollout plan Friday, November 20, 2026.", '2026-11-20'));
});

test('a matching bare weekday refuses an invented deadline or a missing week question', t => {
  const quote = "I'll send the rollout plan Friday.";
  for (const picked of ['2026-11-20', '2026-11-27']) {
    withSources(t, weekdayDeadline('2026-11-20', quote, picked), 1, /which week/i);
  }
  const ledger = weekdayDeadline('2026-11-20', quote);
  ledger.commitments[0].questions = [];
  withSources(t, ledger, 1, /which week/i);
});

function internalCancellation(quote, speaker = 'Dana', date = '2026-11-24') {
  const ledger = cancelled(quote, date, speaker);
  const row = ledger.commitments[0];
  row.title = 'Update the internal checklist';
  row.intendedRecipient = { kind: 'none', name: null, party: null, basis: null };
  row.history = [
    evidence('internal-promise', "I'll update the internal checklist.", '2026-11-16'),
    row.history.at(-1),
  ];
  row.due = null;
  row.dueEvidenceId = null;
  row.questions = [];
  return ledger;
}

test('a dated owner statement can cancel an internal action', t => {
  for (const quote of [
    "I'm dropping the internal checklist.",
    "I'm dropping the internal checklist because we switched to the register.",
    "I won't update the internal checklist.",
    'I no longer need to update the internal checklist.',
  ]) {
    const ledger = internalCancellation(quote);
    verify(t, ledger);
    withSources(t, ledger);
  }
});

test('tentative, undated or non-owner internal cancellation is refused', t => {
  for (const args of [
    ['Maybe I should drop the internal checklist.'],
    ['Should I drop the internal checklist?'],
    ['I watched Riley drop the internal checklist.'],
    ["I won't file the internal checklist."],
    ["I won't update the internal checklist before the audit."],
    ["I won't update the internal checklist on Friday."],
    ["I won't update the internal checklist because I might do it next week."],
    ["I won't update the internal checklist because I'll do it next week."],
    ['Drop the internal checklist.', 'Alex at Acme'],
    ['Drop the internal checklist.', 'Dana', null],
  ]) withSources(t, internalCancellation(...args), 1, /cancellationEvidenceId/);
});

function draftCompletion(quote) {
  const ledger = fallbackLedger(quote);
  const row = ledger.commitments[0];
  row.title = 'Send a draft of the rollout plan';
  row.history[0].quote = "I'll send a draft of the rollout plan Friday.";
  return ledger;
}

test('delivery of the draft completes a promise to send the draft', t => {
  for (const quote of [
    'I sent a draft of the rollout plan to Acme.',
    'I sent the rollout plan draft to Acme.',
    'I sent the draft rollout plan to Acme.',
    'Dana sent the rollout plan draft to Acme for review.',
  ]) {
    const ledger = draftCompletion(quote);
    verify(t, ledger);
    verifySourceProof(t, ledger, 0);
  }
});

test('a draft does not close a final-item promise or excuse a wrong recipient', t => {
  const quote = 'I sent a draft of the rollout plan to Acme.';
  verifySourceProof(t, fallbackLedger(quote), 1);
  const relabeledFinal = draftCompletion(quote);
  relabeledFinal.commitments[0].history[0].quote = "I'll send the rollout plan Friday.";
  relabeledFinal.commitments[0].due = null;
  relabeledFinal.commitments[0].dueEvidenceId = null;
  verify(t, relabeledFinal, 1, /completion/);
  for (const promise of [
    "I'll send a summary about the rollout plan draft.",
    "I'll send a draft of the rollout plan announcement.",
  ]) {
    const relabeled = draftCompletion('Dana sent the rollout plan draft to Acme.');
    const row = relabeled.commitments[0];
    row.history = [{ ...row.history[0], quote: promise }, row.history.at(-1)];
    row.due = null;
    row.dueEvidenceId = null;
    verify(t, relabeled, 1, /completion/);
    verifySourceProof(t, relabeled, 1);
  }
  verifySourceProof(t, draftCompletion('I sent a draft of the rollout plan to Beta.'), 1);
  verifySourceProof(t, draftCompletion('I sent a draft of the rollout plan to Beta for review.'), 1);
  verifySourceProof(t, draftCompletion('I sent a draft of the rollout plan to Acme for internal review.'), 1);
  verifySourceProof(t, fallbackLedger('I sent a draft of the rollout plan to Acme for review.'), 1);
  verifySourceProof(t, draftCompletion('The draft of the rollout plan is ready for internal review.'), 1);
});

test('a short reply moves the one replaceable date even when a past call is mentioned', t => {
  verify(t, sample);
  withSources(t, sample, 0, undefined, sources => {
    const reply = sources.find(source => source.id === 'acme-deadline-2026-11-19');
    reply.text = 'We spoke on Wednesday. The workshop finished Tuesday. The audit ended Monday. ' + reply.text;
  });
});

test('a short reply cannot move a date with a scheduled call in the same message or thread', t => {
  const addCall = sources => {
    const reply = sources.find(source => source.id === 'acme-deadline-2026-11-19');
    reply.text = 'Our review call is Friday. ' + reply.text;
  };
  withSources(t, sample, 1, /which item/i, addCall);
  withSources(t, sample, 1, /which item/i, sources => {
    sources.find(source => source.id === 'acme-deadline-2026-11-19').text =
      'Training starts Friday. Monday works for us instead.';
  });
  const compoundDate = sources => {
    sources.find(source => source.id === 'acme-deadline-2026-11-19').text =
      'We met on Wednesday and the checkout call is Friday. Monday works for us instead.';
  };
  withSources(t, sample, 1, /which item/i, compoundDate);
  const subordinateDate = sources => {
    sources.find(source => source.id === 'acme-deadline-2026-11-19').text =
      'Our checkout call is Friday even though we spoke Wednesday. Monday works for us instead.';
  };
  withSources(t, sample, 1, /which item/i, subordinateDate);
  withSources(t, sample, 1, /which item/i, sources => {
    sources.find(source => source.id === 'acme-deadline-2026-11-19').text =
      'We had Friday reserved for the checkout call. Monday works for us instead.';
  });
  const prior = structuredClone(sample);
  const row = prior.commitments[0];
  row.due = '2026-11-20';
  row.dueEvidenceId = row.history[0].id;
  row.questions = ['Which item should move to Monday, the rollout plan or the review call?'];
  withSources(t, prior, 0, undefined, addCall);
  withSources(t, prior, 0, undefined, compoundDate);
  withSources(t, prior, 0, undefined, subordinateDate);

  row.due = null;
  row.dueEvidenceId = null;
  withSources(t, prior, 1, /due:.*keep any established deadline/i, addCall);

  const { dir } = speakerNotes(t);
  const original = "Message-ID: <reply@example.test>\nIn-Reply-To: <call@example.test>\n\n";
  dir.put('original.txt', original + "Dana: I'll send the rollout plan Friday.\nAlex at Acme: Monday works for us instead.\nDana: The draft is ready.");
  const call = 'Dana: ' + weekTwo.quote + '\nAlex at Acme: Our review call is scheduled for Friday, November 20, 2026.';
  dir.put('update.md', 'Message-ID: <call@example.test>\n\n' + call);
  const args = ['--notes', 'original.txt', 'update.md', 'other.txt'];
  const result = dir.run('list.json', ...args);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /which item/i);

  dir.put('update.md', 'Message-ID: <separate@example.test>\n\n' + call);
  const separate = dir.run('list.json', ...args);
  assert.equal(separate.status, 0, separate.stderr);

  withSources(t, sample, 1, /which item/i, sources => {
    sources.find(source => source.id === 'acme-deadline-2026-11-19').text =
      'Thread: Acme handoff\n\nMonday works for us instead.';
    sources.push({ id: 'thread-schedule', date: '2026-11-18',
      text: 'Thread: Acme handoff\n\nThe materials rehearsal is November 20, 2026.' });
  });
});

test('a short reply needs an existing date and cannot choose between two promises', t => {
  const withoutPriorDate = structuredClone(sample);
  withoutPriorDate.commitments[0].history[0].quote = "I'll send the rollout plan.";
  verify(t, withoutPriorDate, 1, /which item/i);

  const undated = structuredClone(sample);
  undated.commitments[0].history[1].sourceDate = null;
  undated.commitments[0].history[1].quote = 'November 23, 2026 works for us instead.';
  verify(t, undated, 1, /which item/i);

  const two = structuredClone(sample);
  const second = two.commitments[1];
  second.title = 'Send the pricing sheet';
  second.owner = 'Dana';
  second.intendedRecipient = { ...two.commitments[0].intendedRecipient };
  second.history = [evidence('second-due', "I'll send the pricing sheet Friday.", '2026-11-16')];
  second.due = '2026-11-20';
  second.dueEvidenceId = second.history[0].id;
  verify(t, two, 1, /which item/i);
});

function runAllEvidenceModes(t, ledger, unlabeled) {
  const dir = workspace(t);
  dir.put('list.json', ledger);
  const history = ledger.commitments.flatMap(commitment => commitment.history);
  const sources = history.map(entry => ({
    id: entry.sourceId, date: entry.sourceDate, speaker: entry.speaker, text: entry.quote,
  }));
  dir.put('sources.json', { sources });
  const noteFiles = history.map((entry, index) => {
    const filename = 'note-' + index + '.txt';
    const headers = ['Source ID: ' + entry.sourceId];
    if (entry.sourceDate) headers.push('Date: ' + entry.sourceDate);
    if (entry.speaker && entry !== unlabeled) headers.push('Speaker: ' + entry.speaker);
    dir.put(filename, headers.join('\n') + '\n\n' + entry.quote);
    return filename;
  });

  const manifest = ['--sources', 'sources.json'];
  const notes = ['--notes', ...noteFiles];
  return [[], manifest, notes, [...manifest, ...notes]].map(args => dir.run('list.json', ...args));
}

const directDelivery = 'Dana sent the rollout plan to Acme.';

for (const [name, quote, expected, options = {}] of [
  ['a receipt sent while reading the plan', 'Dana sent a receipt to Acme while reading the rollout plan.', [1, 1, 1, 1]],
  ['an invoice received while reading the plan', 'Acme received an invoice while reading the rollout plan.', [1, 1, 1, 1]],
  ['a plan included in personal notes', 'Dana included the rollout plan in her notes on Acme.', [1, 1, 1, 1]],
  ['direct delivery to the agreed recipient', directDelivery, [0, 0, 0, 0]],
  ['email contact about the plan', 'Dana emailed Acme about the rollout plan.', [1, 1, 1, 1]],
  ['delivery dated before the promise', directDelivery, [1, 1, 1, 1], { date: '2026-11-15' }],
  ['delivery reported by an unrelated speaker', directDelivery, [1, 1, 1, 1], { speaker: 'Pat Vale' }],
  ['delivery reported by a recipient-side speaker', directDelivery, [0, 0, 0, 0], { speaker: 'Alex at Acme' }],
  ['unlabeled owner confirmation', 'Dana updated the internal checklist.', [0, 0, 1, 1],
    { internal: true, omitSpeaker: true }],
  ['labeled owner confirmation', 'Dana updated the internal checklist.', [0, 0, 0, 0], { internal: true }],
  ['a recipient mentioned only in a separate clause', 'Dana sent the rollout plan while Acme watched.', [1, 1, 1, 1]],
  ['the plan included in an unsent email', "Dana's unsent email to Acme included the rollout plan.", [1, 1, 1, 1]],
  ['an imagined delivery', 'Dana imagined she sent the rollout plan to Acme.', [1, 1, 1, 1]],
  ['an almost completed delivery', 'Dana almost sent the rollout plan to Acme.', [1, 1, 1, 1]],
  ['forwarding the promised item to the recipient', 'Dana forwarded Acme the rollout plan.', [1, 0, 0, 0]],
  ['sending the promised item with an explicit channel', 'Dana sent the rollout plan to Acme in an email.', [1, 0, 0, 0]],
  ['a confirmer supported only by a later same-day entry', directDelivery, [1, 1, 1, 1],
    { speaker: 'Pat Vale', sameDay: 'after' }],
  ['a confirmer supported by an earlier same-day entry', directDelivery, [0, 0, 0, 0],
    { speaker: 'Pat Vale', sameDay: 'before' }],
]) {
  test('four-mode proof: ' + name, t => {
    const ledger = fallbackLedger(quote, options.date, options.speaker);
    const row = ledger.commitments[0];
    const proof = row.history.at(-1);
    if (options.sameDay) {
      const index = options.sameDay === 'before' ? row.history.length - 1 : row.history.length;
      row.history.splice(index, 0, evidence('same-day-proof', quote, proof.sourceDate, proof.speaker));
    }
    if (options.internal) {
      row.title = 'Update the internal checklist';
      row.due = null;
      row.dueEvidenceId = null;
      row.intendedRecipient = { kind: 'none', name: null, party: null, basis: null };
      row.history = [evidence('checklist-promise', "I'll update the internal checklist.", '2026-11-16'), proof];
      row.completion.proofType = 'owner_confirmation';
      row.completion.recipient = null;
    }

    const results = runAllEvidenceModes(t, ledger, options.omitSpeaker ? proof : undefined);
    assert.deepEqual(results.map(result => result.status), expected,
      'Exit codes in order: list only, sources, notes, both.\n'
      + results.map(result => result.stderr.trim() || '(no errors)').join('\n'));
    results.forEach((result, index) => {
      if (expected[index] === 1) assert.match(result.stderr, /acme-rollout-plan.*completion\.evidenceId/i);
      if (options.omitSpeaker && expected[index] === 1) assert.match(result.stderr, /Who said it and when\?/);
    });
  });
}

const movedRolloutDeadline = 'The rollout plan moved to November 27, 2026.';

for (const [name, ledger, expected, diagnostic] of [
  ['1. an unrelated speaker cannot move an established deadline',
    changedDue(movedRolloutDeadline, '2026-11-21', 'Morgan at Beta', '2026-11-27'), 1, /dueEvidenceId/],
  ['2. a named recipient-side speaker can move an established deadline',
    changedDue(movedRolloutDeadline, '2026-11-21', 'Alex at Acme', '2026-11-27'), 0],
  ['3. the owner can move an established deadline',
    changedDue(movedRolloutDeadline, '2026-11-21', 'Dana', '2026-11-27'), 0],
  ['4. an established deadline cannot silently disappear', (() => {
    const ledger = structuredClone(sample);
    const row = ledger.commitments[0];
    row.due = null;
    row.dueEvidenceId = null;
    return ledger;
  })(), 1, /acme-rollout-plan due:/],
  ...['Unresolved', 'Open'].map(status => {
    const ledger = weekdayDeadline('2026-11-20', "I'll send the rollout plan Friday.");
    ledger.commitments[0].status = status;
    return ['5. a same-weekday deadline with a week question marked ' + status,
      ledger, status === 'Open' ? 0 : 1, /acme-rollout-plan status:/];
  }),
  ['6. tomorrow in a dated promise establishes the next calendar day',
    weekdayDeadline('2026-11-16', "I'll send the rollout plan tomorrow.", '2026-11-17'), 0],
  ['7. a real conflict needs a question even when both quotes are kept', (() => {
    const ledger = weekdayDeadline('2026-11-24', 'The rollout plan is due November 26, 2026.');
    const row = ledger.commitments[0];
    row.history.push(evidence('conflicting-date', 'The rollout plan is due November 27, 2026.'));
    row.status = 'Unresolved';
    row.questions = [];
    return ledger;
  })(), 1, /acme-rollout-plan questions:/],
]) {
  test('four-mode deadline: ' + name, t => {
    const results = runAllEvidenceModes(t, ledger);
    const actual = results.map(result => result.status);
    assert.deepEqual(actual, Array(4).fill(expected),
      'Exit codes in order: list only, sources, notes, both.\n'
      + results.map(result => result.stderr.trim() || '(no errors)').join('\n'));
    if (expected === 1) {
      for (const result of results) assert.match(result.stderr, diagnostic);
    }
  });
}

test('four-mode deadline: a prepended unrelated date cannot displace the agreed deadline', t => {
  for (const date of ['2026-11-21', '2026-11-15', '2026-11-16']) {
    const ledger = structuredClone(sample);
    const row = ledger.commitments[0];
    const entry = evidence('prepended-deadline', 'The rollout plan is due November 27, 2026.',
      date, 'Morgan at Beta');
    if (date === '2026-11-16') row.history[0].quote = 'The rollout plan is due November 20, 2026.';
    row.history.unshift(entry);
    for (const result of runAllEvidenceModes(t, ledger)) {
      assert.equal(result.status, 0, result.stderr);
    }

    row.due = '2026-11-27';
    row.dueEvidenceId = entry.id;
    for (const result of runAllEvidenceModes(t, ledger)) {
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, /acme-rollout-plan dueEvidenceId:/);
    }
  }
});

test('four-mode deadline: an unrelated same-weekday claim cannot erase the agreed deadline', t => {
  const ledger = openWith(evidence('unrelated-weekday', 'The rollout plan is due Saturday.',
    '2026-11-21', 'Morgan at Beta'));
  const row = ledger.commitments[0];
  for (const result of runAllEvidenceModes(t, ledger)) {
    assert.equal(result.status, 0, result.stderr);
  }

  row.due = null;
  row.dueEvidenceId = null;
  row.questions = ['Which week was meant by Saturday?'];
  for (const result of runAllEvidenceModes(t, ledger)) {
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /acme-rollout-plan due:/);
  }
});

test('a Desk import preserves a saved blank date with an inherited date quote', t => {
  const dir = workspace(t);
  const history = [{
    label: 'Monday, Nov 16, 2026 · Dana',
    quote: "I'll send the rollout plan Friday.",
    effect: 'Commitment recorded.',
  }];
  dir.put('desk.json', deskExport({ due: null, history }));
  const imported = dir.run('--import-desk', 'desk.json');
  assert.equal(imported.status, 0, imported.stderr);
  const ledger = JSON.parse(imported.stdout);
  const row = ledger.commitments[0];
  assert.equal(row.due, null);
  assert.equal(row.dueEvidenceId, null);
  dir.put('list.json', ledger);
  const inherited = dir.run('list.json');
  assert.equal(inherited.status, 0, inherited.stderr);

  row.history.push(evidence('agreed-new-desk-date', 'The rollout plan moved to November 27, 2026.'));
  dir.put('list.json', ledger);
  const changed = dir.run('list.json');
  assert.equal(changed.status, 1, changed.stderr);
  assert.match(changed.stderr, /due:.*keep the established deadline/i);
});

test('a same-weekday Desk import keeps the active row Open and retains the saved status', t => {
  const dir = workspace(t);
  const original = JSON.stringify(deskExport({ due: null, status: 'Unresolved', history: [{
    label: 'Friday, Nov 20, 2026 · Dana',
    quote: "I'll send the rollout plan Friday.",
    effect: 'The week is unclear.',
  }] }));
  dir.put('desk.json', original);
  const imported = dir.run('--import-desk', 'desk.json');
  assert.equal(imported.status, 0, imported.stderr);
  const ledger = JSON.parse(imported.stdout);
  const [row] = ledger.commitments;
  assert.equal(ledger.deskSources[0].text, original);
  assert.equal(row.status, 'Open');
  assert.equal(row.due, null);
  assert.equal(row.dueEvidenceId, null);
  assert.ok(row.questions.some(question => /\bweek\b/i.test(question)));
  dir.put('list.json', ledger);
  const reread = dir.run('list.json');
  assert.equal(reread.status, 0, reread.stderr);
});

function promiseMakerDeadline(owner, name, quote) {
  const ledger = structuredClone(sample);
  const [row] = ledger.commitments;
  ledger.commitments = [row];
  row.owner = owner;
  row.madeBy = { kind: 'unknown', name };
  row.history = [evidence('maker-promise', quote, '2026-11-16', name)];
  row.due = '2026-11-25';
  row.dueEvidenceId = row.history[0].id;
  row.questions = [];
  return ledger;
}

const assignedMakerPromise = 'Dana will send the rollout plan by November 25, 2026.';

for (const [name, owner, maker, quote, expected] of [
  ['A. a named maker can state the original deadline for the owner',
    'Dana', 'Sam Ortiz', assignedMakerPromise, 0],
  ['B. a named maker can state the original deadline with an Unassigned owner',
    'Unassigned', 'Pat Vale', "We'll send the rollout plan by November 25, 2026.", 0],
  ['C. the named maker cannot move the original deadline',
    'Dana', 'Sam Ortiz', assignedMakerPromise, 1],
]) {
  test('four-mode promise maker: ' + name, t => {
    const ledger = promiseMakerDeadline(owner, maker, quote);
    if (expected === 1) {
      const row = ledger.commitments[0];
      const update = evidence('maker-revision', movedRolloutDeadline, '2026-11-21', maker);
      row.history.push(update);
      row.due = '2026-11-27';
      row.dueEvidenceId = update.id;
    }
    const results = runAllEvidenceModes(t, ledger);
    assert.deepEqual(results.map(result => result.status), Array(4).fill(expected),
      results.map(result => result.stderr.trim() || '(no errors)').join('\n'));
    if (expected === 1) {
      for (const result of results) assert.match(result.stderr, /dueEvidenceId:.*deadline change/i);
    }
  });
}

test('four-mode promise maker: a separate schedule statement cannot establish a deadline', t => {
  for (const quote of [assignedMakerPromise, 'The rollout plan is due November 25, 2026.']) {
    const ledger = promiseMakerDeadline('Dana', 'Sam Ortiz', quote);
    if (quote === assignedMakerPromise) ledger.commitments[0].madeBy.name = 'Pat Vale';
    for (const result of runAllEvidenceModes(t, ledger)) {
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, /dueEvidenceId:.*(?:initial|first|establish)/i);
      assert.doesNotMatch(result.stderr, /deadline change/i);
    }
  }
});

test('four-mode promise maker: a later pledge cannot take the place of the original promise', t => {
  for (const [originalQuote, originalSpeaker, originalDue] of [
    [assignedMakerPromise, 'Sam Ortiz', '2026-11-25'],
    ['Dana will send the rollout plan.', 'Sam Ortiz', null],
    ["I'll send the rollout plan.", 'Dana', null],
    ['The rollout plan is due November 25, 2026.', 'Dana', '2026-11-25'],
  ]) {
    const ledger = promiseMakerDeadline('Dana', 'Sam Ortiz', originalQuote);
    const row = ledger.commitments[0];
    row.history[0].speaker = originalSpeaker;
    const update = evidence('maker-repeat', 'Dana will send the rollout plan by November 27, 2026.',
      '2026-11-21', 'Sam Ortiz');
    row.history.unshift(update);
    row.due = '2026-11-27';
    row.dueEvidenceId = update.id;
    for (const result of runAllEvidenceModes(t, ledger)) {
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, /dueEvidenceId:/);
    }

    row.due = originalDue;
    row.dueEvidenceId = row.due === null ? null : row.history[1].id;
    for (const result of runAllEvidenceModes(t, ledger)) {
      assert.equal(result.status, 0, result.stderr);
    }
  }
});

test('promise maker deadline: an original note must attribute the quote to the named maker', t => {
  const dir = workspace(t);
  const ledger = promiseMakerDeadline('Dana', 'Sam Ortiz', assignedMakerPromise);
  const [entry] = ledger.commitments[0].history;
  dir.put('list.json', ledger);
  dir.put('sources.json', {
    sources: [{ id: entry.sourceId, date: entry.sourceDate, speaker: entry.speaker, text: entry.quote }],
  });
  dir.put('note.txt', [
    'Source ID: ' + entry.sourceId,
    'Date: ' + entry.sourceDate,
    'Speaker: Pat Vale',
    '',
    entry.quote,
  ].join('\n'));

  for (const args of [[], ['--sources', 'sources.json']]) {
    const result = dir.run('list.json', ...args, '--notes', 'note.txt');
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /dueEvidenceId:.*Who said it and when\?/);
    assert.doesNotMatch(result.stderr, /deadline change/i);
  }
});

test('four-mode promise maker: the original pledge can leave a same-weekday deadline open', t => {
  const ledger = promiseMakerDeadline('Dana', 'Sam Ortiz', 'Dana will send the rollout plan Monday.');
  const [row] = ledger.commitments;
  row.due = null;
  row.dueEvidenceId = null;
  row.questions = ['Which week did Sam mean by Monday?'];
  for (const result of runAllEvidenceModes(t, ledger)) {
    assert.equal(result.status, 0, result.stderr);
  }

  row.status = 'Unresolved';
  for (const result of runAllEvidenceModes(t, ledger)) {
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /status:.*Keep the row Open/i);
  }
});

test('four-mode promise maker: revision words in an item name do not make the promise a revision', t => {
  const ledger = promiseMakerDeadline('Dana', 'Sam Ortiz',
    'Dana will send the changed checklist by November 25, 2026.');
  ledger.commitments[0].title = 'Send the changed checklist';
  for (const result of runAllEvidenceModes(t, ledger)) {
    assert.equal(result.status, 0, result.stderr);
  }
});
