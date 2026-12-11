import assert from 'node:assert/strict';
import test from 'node:test';
import { signContent, signHtml, signPolling } from '../src/sign';
import type { Entry, Snapshot } from '../src/types';

const address = '0x1111111111111111111111111111111111111111' as const;
const entry: Entry = { address, owner: address, message: 'Current message', name: 'Author', score: '1', totalFunds: '1', aggregateRate: '0', legacyFloor: '0', moderated: false, views: 0 };
const snapshot = { top: address.toUpperCase(), entries: [entry], name: 'Sample', strategy: 'sale', minimum: '1000000000000000' } as unknown as Snapshot;

test('the sign uses the current winner and follows Markee moderation state', () => {
  assert.deepEqual(signContent(snapshot), { entry, visibility: 'visible', message: entry.message, standIn: false });
  assert.equal(signContent({ ...snapshot, entries: [{ ...entry, moderated: true }] }).visibility, 'flagged');
  assert.equal(signContent({ ...snapshot, entries: [{ ...entry, moderated: null }] }).visibility, 'unavailable');
  assert.equal(signContent({ ...snapshot, top: null }).entry, null);
});

test('on a board that requires approval the sign shows the last approved message while the leader is unapproved', () => {
  const unapproved = { ...entry, message: 'Not approved yet', moderated: true, unapproved: true };
  const held = { ...snapshot, entries: [unapproved], lastApproved: { message: 'Last approved message', name: 'Author' } };
  assert.deepEqual(signContent(held), { entry: unapproved, visibility: 'visible', message: 'Last approved message', standIn: true });
  const html = signHtml(held, true);
  assert.match(html, /Last approved message/);
  assert.doesNotMatch(html, /Not approved yet|class="message obscured"|This message has been flagged/);
  assert.equal(signContent({ ...snapshot, entries: [unapproved] }).visibility, 'flagged', 'without a last approved message the leader stays hidden');
});

test('unknown moderation withholds message; flagged content is blurred and excluded from view tracking', () => {
  const unknown = signHtml({ ...snapshot, entries: [{ ...entry, moderated: null }] }, true);
  assert.doesNotMatch(unknown, /Current message|Author/);
  assert.match(unknown, /Message unavailable\. Moderation could not be checked\./);
  assert.doesNotMatch(unknown, /This is a sign/);
  assert.doesNotMatch(unknown, new RegExp(entry.message));
  // Only the initial request shows loading bars; a completed but unchecked snapshot is explicit.
  assert.match(signHtml(null, true), /class="skeleton-lines" role="status" aria-label="Loading the Markee sign"/);
  const flagged = signHtml({ ...snapshot, entries: [{ ...entry, moderated: true }] }, true);
  assert.match(flagged, /class="message obscured" aria-hidden="true"/);
  assert.match(flagged, /This message has been flagged/);
});

test('the sign shows the change amount for sale and monthly rate for rent; action can be disabled', () => {
  const sale = signHtml(snapshot, true);
  assert.match(sale, /<button class="sign has-rate" type="button" data-markee-open/);
  const fundedSale = signHtml({ ...snapshot, entries: [{ ...entry, score: '500000000000000000', totalFunds: '500000000000000000' }] }, true);
  assert.match(fundedSale, /class="rate">0\.501 ETH to change<\/span>/);
  assert.doesNotMatch(fundedSale, /ETH\/mo to change/);
  assert.match(sale, /aria-label="0 views"/);
  assert.match(sale, />Current message<\/span>/);
  assert.match(sale, /class="logo-dark" src="data:image\/png;base64,/);
  assert.match(sale, /class="logo-light" src="data:image\/png;base64,/);
  assert.doesNotMatch(sale, /<button[^>]*>.*<button/s);
  const rent = signHtml({ ...snapshot, strategy: 'rent' }, true);
  assert.match(rent, /class="rate">0\.002 ETH\/mo to change<\/span>/);
  assert.match(signHtml(snapshot, false), /<div class="sign" aria-label="Sample Markee sign"/);
  assert.doesNotMatch(signHtml(snapshot, false), /class="watermark"/);
  assert.doesNotMatch(signHtml(snapshot, false), /class="rate"/);
});

function fakeTimers() {
  const pending = new Map<number, { callback: () => void; ms: number }>();
  let next = 0;
  return {
    pending,
    timers: { set: (callback: () => void, ms: number) => { pending.set(++next, { callback, ms }); return next; }, clear: (handle: unknown) => { pending.delete(handle as number); } },
    fire() { const [id, timer] = [...pending][0]; pending.delete(id); timer.callback(); },
  };
}
function fakePage(hidden = false) {
  const listeners = new Set<() => void>();
  return {
    listeners,
    page: { hidden: () => hidden, onShow(listener: () => void) { listeners.add(listener); return () => listeners.delete(listener); } },
    set(value: boolean) { hidden = value; if (!value) listeners.forEach(l => l()); },
  };
}

test('the sign refreshes on its interval while the page is visible', () => {
  const { pending, timers, fire } = fakeTimers();
  let runs = 0;
  const polling = signPolling(() => runs++, 60_000, fakePage().page, timers);
  polling.schedule();
  assert.equal([...pending.values()][0].ms, 60_000);
  fire();
  assert.equal(runs, 1);
});

test('a refresh due while the page is hidden waits, and runs once when the page is shown', () => {
  const { pending, timers, fire } = fakeTimers();
  const visibility = fakePage();
  let runs = 0;
  const polling = signPolling(() => runs++, 60_000, visibility.page, timers);
  polling.schedule();
  visibility.set(true);
  fire();
  assert.equal(runs, 0, 'no request from a hidden page');
  assert.equal(pending.size, 0, 'nothing else is scheduled while hidden');
  visibility.set(false);
  assert.equal(runs, 1);
  visibility.set(true); visibility.set(false);
  assert.equal(runs, 1, 'showing the page again without a due refresh does nothing');
});

test('showing the page does not refresh early when nothing is due, and stop removes the listener', () => {
  const { pending, timers } = fakeTimers();
  const visibility = fakePage();
  let runs = 0;
  const polling = signPolling(() => runs++, 60_000, visibility.page, timers);
  polling.schedule();
  visibility.set(true); visibility.set(false);
  assert.equal(runs, 0);
  polling.stop();
  assert.equal(pending.size, 0);
  assert.equal(visibility.listeners.size, 0);
});

test('a sign without a document still refreshes on its interval', () => {
  const { timers, fire } = fakeTimers();
  let runs = 0;
  const polling = signPolling(() => runs++, 10_000, null, timers);
  polling.schedule(); fire();
  assert.equal(runs, 1);
});
