import { openHostedCheckout } from './checkout.js';
import { errorMessage } from './errors.js';
import { discoverWallets, MarkeeClient, MarkeeError, type DiscoveredWallet, type PendingWalletOperation } from './client.js';
import { escapeHtml as e, formatEth, parseEth, shortAddress } from './amount.js';
import { styles } from './styles.js';
import { createThemeController } from './theme.js';
import { fundingPresets, MONTH } from './presentation.js';
import type { MessageCheck, MarkeeTheme } from './types.js';
import type { Action, Address, AdminOperation, AdminResult, Authorization, EIP1193Provider, Entry, Placement, PlacementInput, PreparedAction, SDKOptions, Snapshot, TransactionResult } from './types.js';
import { resolvePlacementInput } from './placement-input.js';

export type ModalOptions = PlacementInput & { onClose?: () => void; theme?: MarkeeTheme };
type ResolvedModalOptions = { placement: Placement; onClose?: () => void; theme?: MarkeeTheme };
type FormState = { kind: 'fund' | 'stream' | 'edit'; entry: Entry };
const exact = (raw: string) => { const n = BigInt(raw); return `${n / 10n ** 18n}.${(n % 10n ** 18n).toString().padStart(18, '0')}`.replace(/\.?0+$/, '') || '0'; };
const bidStep = 10n ** 15n;
const roundedBid = (raw: bigint) => exact(((raw > 0n && raw < bidStep / 2n ? bidStep : ((raw + bidStep / 2n) / bidStep) * bidStep)).toString());
/** Wei rounded up to two significant figures, so a displayed minimum is never below the real one. */
const ceilToTwoSignificant = (raw: string) => {
  const n = BigInt(raw);
  if (n <= 0n) return '0';
  const digits = n.toString().length;
  if (digits <= 2) return exact(raw);
  const unit = 10n ** BigInt(digits - 2);
  return exact((((n + unit - 1n) / unit) * unit).toString());
};
const infoTip = (text: string) => `<button type="button" class="info-tip" data-cmd="tip" data-tip="${e(text)}" aria-label="${e(text)}" aria-expanded="false">ⓘ</button>`;
/**
 * Messages on a board, matching the Markee app: the empty seed Markee every board starts with doesn't count.
 * Call with a first-page snapshot. When the whole board is on it and moderation has loaded, count the
 * non-blank entries; otherwise use markeeCount minus the seed.
 */
export const boardMessageCount = (s: Pick<Snapshot, 'entries' | 'nextOffset' | 'count'>) => {
  if (s.nextOffset === null && s.entries.every(entry => entry.moderated !== null && entry.moderated !== undefined)) {
    return s.entries.filter(entry => !(entry.moderated === false && !entry.message.trim() && !entry.name?.trim())).length;
  }
  return Math.max(0, s.count - 1);
};
const btn = (cmd: string, label: string, cls = '', attrs = '') => `<button type="button" class="btn ${cls}" data-cmd="${cmd}" ${attrs}>${label}</button>`;
const link = (url: string, label: string) => /^https:\/\//.test(url) ? `<a href="${e(url)}" target="_blank" rel="noopener noreferrer">${e(label)} ↗</a>` : '';
const validBaseBeneficiary = (value: string) => /^0x[0-9a-fA-F]{40}$/.test(value.trim()) && !/^0x0{40}$/i.test(value.trim());

/** Compare platform placements by identity, not by key order or ID formatting. */
function samePlatformPlacement(a: Placement | undefined, b: Placement): boolean {
  if (a?.kind !== 'platform-community' || b.kind !== 'platform-community') return false;
  const id = (p: typeof b) => { try { return p.platformId === 'gardens' ? p.communityId.toLowerCase() : BigInt(p.communityId).toString(); } catch { return p.communityId; } };
  return a.platformId === b.platformId && a.chainId === b.chainId && id(a) === id(b);
}

// Rabby Safe proposals with approvals go through Safe MultiSend as a delegatecall. Rabby's preview
// simulates that batch as a plain call, which MultiSend rejects by design, so it reports a failure.
// Keep in sync with RABBY_MULTISEND_PREVIEW_NOTE in frontend/lib/tx/safeMultiSend.ts.
const RABBY_MULTISEND_PREVIEW_NOTE = 'Rabby\'s preview may say "Simulation failed: MultiSend should only be called via delegatecall". That is expected: Rabby previews this batch as a plain call, and your Safe runs it as a delegatecall, as Safe batches always do. You can sign it.';

export class MarkeeModal {
  private host: HTMLDivElement;
  private root: ShadowRoot;
  private theme: ReturnType<typeof createThemeController>;
  private snapshot?: Snapshot;
  private cardAvailable = false;
  private checkoutChecked = false;
  private account: Address | null = null;
  private observedAccount: Address | null | undefined;
  private tab = 'main';
  private leaderboardOpen = false;
  private initialSelection = false;
  private renderedView = '';
  private form?: FormState;
  private queuedNameEdit?: { markee: Address; account: Address; name: string; afterHash?: string; afterReviewId?: string };
  private balanceMode: 'wrap' | 'unwrap' = 'wrap';
  private review?: PreparedAction;
  private streamConfirmation?: Awaited<ReturnType<MarkeeClient['streamConfirmation']>>;
  private streamPanelHeight?: number;
  private preparingStream = false;
  private approvedStream?: { reviewId: string; explorerUrl: string };
  private authorization?: { kind: 'activate' | 'claim' | 'platform-activate'; value: Authorization; account: Address };
  private selectedStrategy: 'sale' | 'rent' = 'rent';
  private baseBeneficiary = '';
  private adminResult?: AdminResult;
  private adminProcessing = false;
  private result?: TransactionResult;
  private pending?: PendingWalletOperation;
  private restartingSafe?: string;
  private expandedWalletRecovery?: string;
  private wallets?: DiscoveredWallet[];
  private messageCheck?: MessageCheck;
  private checkedMessage = '';
  private messageTimer?: ReturnType<typeof setTimeout>;
  private messageEpoch = 0;
  private pendingMessage?: { action: Action; card: boolean };
  private approvedMessage?: string;
  private busy = false;
  private busyMessage = 'Working…';
  private error = '';
  private closed = false;
  private epoch = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private accountTimer?: ReturnType<typeof setTimeout>;
  private watched?: EIP1193Provider;
  private previousFocus: HTMLElement | null;
  private previousOverflow: string;
  private abort = new AbortController();
  private drafts = new Map<string, Record<string, string>>();
  private viewObserver?: IntersectionObserver;
  private viewed = new Set<string>();
  private walletChanged = () => { this.handleWalletChange(); };
  private handleWalletChange() {
    // Wallet confirmation can switch chains. Keep its review until the request
    // resolves; account polling catches a real account change after the task.
    if (this.busy || this.preparingStream || this.closed) return;
    this.initialSelection = false;
    this.queuedNameEdit = undefined;
    this.review = undefined; this.authorization = undefined; this.form = undefined; this.tab = 'main';
    this.result = undefined; this.error = ''; this.baseBeneficiary = '';
    this.snapshot = undefined;
    this.render();
    void this.reload();
  };
  constructor(readonly client: MarkeeClient, readonly options: ResolvedModalOptions) {
    if (typeof document === 'undefined') throw new Error('Open the Markee modal in a browser.');
    if (options.placement.kind === 'platform-community' && options.placement.platformId === 'revnet') {
      this.selectedStrategy = 'sale';
    }
    if (options.placement.kind === 'board') client.registerSite(options.placement);
    this.previousFocus = document.activeElement as HTMLElement | null;
    this.previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    this.host = document.createElement('div');
    this.host.setAttribute('data-markee-modal', '');
    this.root = this.host.attachShadow({ mode: 'open' });
    this.theme = createThemeController(this.host, options.theme ?? client.options.theme);
    document.body.appendChild(this.host);
    this.root.addEventListener('click', this.onClick);
    this.root.addEventListener('submit', this.onSubmit);
    this.root.addEventListener('keydown', this.onKey);
    this.root.addEventListener('input', event => { if ((event.target as HTMLElement).id === 'base-beneficiary') this.baseBeneficiary = (event.target as HTMLInputElement).value; this.captureDraft(); this.updateFields(); this.scheduleMessageCheck(); });
    void client.request<{ enabled: boolean }>('checkout/config').then(config => { this.cardAvailable = config.enabled === true; }).catch(() => {}).finally(() => { this.checkoutChecked = true; this.render(); });
    this.render(); this.root.querySelector<HTMLButtonElement>('[data-cmd="close"]')?.focus(); void this.reload(); void this.watchAccount();
  }
  close() {
    if (this.closed) return;
    this.closed = true; this.abort.abort(); clearTimeout(this.timer); clearTimeout(this.accountTimer);
    this.viewObserver?.disconnect();
    this.theme.destroy();
    this.watched?.removeListener?.('accountsChanged', this.walletChanged);
    this.watched?.removeListener?.('chainChanged', this.walletChanged);
    this.host.remove(); document.body.style.overflow = this.previousOverflow;
    this.previousFocus?.focus(); this.options.onClose?.();
  }
  /** Replace the theme without resetting the active form, wallet, or transaction. */
  setTheme(theme?: MarkeeTheme) { if (!this.closed) this.theme.set(theme); }
  private async watchAccount() {
    try {
      const provider = await this.client.provider();
      if (provider !== this.watched) {
        this.watched?.removeListener?.('accountsChanged', this.walletChanged);
        this.watched?.removeListener?.('chainChanged', this.walletChanged);
        this.watched = provider || undefined;
        provider?.on?.('accountsChanged', this.walletChanged); provider?.on?.('chainChanged', this.walletChanged);
      }
      const account = await this.client.account();
      if (this.closed) return;
      // Compare wallet observations, not the last API snapshot. A slow initial
      // snapshot must not look like a wallet change and invalidate itself every poll.
      if (this.observedAccount === undefined) this.observedAccount = account;
      else if (account?.toLowerCase() !== this.observedAccount?.toLowerCase() && !this.busy && !this.preparingStream) {
        this.observedAccount = account;
        this.walletChanged();
      }
    } catch { /* A disconnected wallet does not prevent public browsing. */ }
    if (!this.closed) this.accountTimer = setTimeout(() => void this.watchAccount(), 2000);
  }
  private async reload(offset?: number, refreshView = true) {
    const epoch = ++this.epoch;
    try {
      const account = await this.client.account().catch(() => null);
      const data = await this.client.snapshot(this.options.placement, account, offset, this.abort.signal);
      if (this.closed || epoch !== this.epoch) return;
      this.account = account; this.snapshot = data; this.error = '';
      if (this.tab === 'activation' && data.community?.integration.status !== 'not_integrated') this.tab = 'community';
      if (this.options.placement.kind === 'platform-community' && data.board && data.chainId === 8453) {
        this.client.registerSite({ kind: 'board', chainId: 8453, address: data.board });
      }
      // The board's message count is known from the first page; later pages only hold a slice of it.
      if (!offset) this.messageCount = boardMessageCount(data);
      if (this.form) this.form.entry = data.entries.find(entry => entry.address.toLowerCase() === this.form!.entry.address.toLowerCase()) ?? this.form.entry;
      if (!this.initialSelection && account) {
        this.initialSelection = true;
        const entry = data.entries.find(entry => entry.address.toLowerCase() === data.wallet?.backedMarkee?.toLowerCase())
          ?? data.entries.find(entry => entry.owner.toLowerCase() === account.toLowerCase());
        // Not when Review Payment connected the wallet: the review continues with the form the visitor filled in.
        if (entry && !this.form && !this.reviewAfterConnect && !this.drafts.get('create')?.message) this.form = { kind: data.strategy === 'rent' ? 'stream' : 'fund', entry };
      }
      if (this.options.placement.kind === 'gardens-community') this.adminResult = this.client.communityReceipt(this.options.placement) || undefined;
      this.pending = account ? this.client.pendingOperation(this.options.placement, account) : undefined;
      const auth = this.client.pendingAuthorization();
      this.adminProcessing = !!auth && auth.account.toLowerCase() === account?.toLowerCase() && auth.chainId === this.options.placement.chainId && (
        this.options.placement.kind === 'gardens-community' && auth.community?.toLowerCase() === this.options.placement.community.toLowerCase()
        || this.options.placement.kind === 'platform-community' && samePlatformPlacement(auth.placement, this.options.placement));
      if (refreshView) this.render();
      if (this.pending && (!('phase' in this.pending) || this.pending.safeProposal || this.pending.phase !== 'submitting')) void this.poll();
    } catch (error) { if (!this.closed && epoch === this.epoch) this.fail(error); }
  }
  private fail(error: unknown) { this.error = errorMessage(error); this.render(); }
  private async task(work: () => Promise<void>) {
    if (this.busy) return;
    this.busy = true; this.error = ''; this.render();
    try { await work(); } catch (error) { this.fail(error); }
    finally { this.busy = false; this.busyMessage = 'Working…'; this.render(); }
  }
  private reviewAfterConnect = false;
  private messageCount?: number;
  /** Review Payment without a wallet (For Rent): connect one, then continue to the review. */
  private async connectAndReview() {
    this.reviewAfterConnect = true;
    try { await this.connect(); } catch (error) { this.reviewAfterConnect = false; throw error; }
    if (this.account) this.continueToReview();
    // The wallet picker (several wallets) continues on selection; otherwise say why nothing happened.
    else if (!this.wallets) { this.reviewAfterConnect = false; throw new Error('No wallet connected. Connect a wallet to rent this sign.'); }
  }
  /** After Review Payment connected a wallet, carry on to the review once the form is back on screen. */
  private continueToReview() {
    if (!this.reviewAfterConnect) return;
    this.reviewAfterConnect = false;
    // After the current task finishes and re-renders: a submit while busy would be ignored.
    setTimeout(() => this.root.querySelector<HTMLFormElement>('form#markee-action')?.requestSubmit(), 0);
  }
  private async connect() {
    if (!this.client.options.wallet) {
      const wallets = await discoverWallets();
      if (wallets.length > 1) { this.wallets = wallets; this.render(); return; }
    }
    // ConnectKit renders in the host document. Temporarily release our overlay while
    // the host's wallet picker is open, so neither focus nor stacking blocks it.
    this.host.style.visibility = 'hidden';
    try { await this.client.connect(); } finally { this.host.style.visibility = ''; }
    await this.reload();
  }
  private async checkMessage(message: string): Promise<MessageCheck> {
    try { return await this.client.checkMessage(message, this.options?.placement); }
    catch { return { enabled: true, state: 'unavailable', reason: 'Moderation check unavailable', contentHash: '', engine: '', policyVersion: '' }; }
  }
  private scheduleMessageCheck() {
    clearTimeout(this.messageTimer);
    const input = this.root.querySelector<HTMLTextAreaElement>('[name="message"]');
    const token = ++this.messageEpoch;
    this.pendingMessage = undefined; this.approvedMessage = undefined;
    if (!input) return;
    const message = input.value;
    const box = this.root.querySelector<HTMLElement>('[data-message-check]');
    if (box) box.textContent = '';
    this.messageTimer = setTimeout(async () => {
      const result = await this.checkMessage(message);
      if (this.closed || token !== this.messageEpoch || input.value !== message) return;
      this.checkedMessage = message; this.messageCheck = result;
      if (box) box.textContent = result.enabled && result.state !== 'pass' ? `${result.reason || 'Moderation check unavailable'} Your published message may be hidden.` : '';
    }, 400);
  }
  private async prepare(action: Action, accepted = false) {
    if (!accepted && (action.kind === 'create' || action.kind === 'create-stream' || action.kind === 'edit-message')) {
      const result = await this.checkMessage(action.message);
      this.checkedMessage = action.message; this.messageCheck = result;
      if (result.enabled && result.state !== 'pass') { this.pendingMessage = { action, card: false }; return; }
    }
    if (this.pending) throw new Error('Check your pending transaction before preparing another action.');
    if (!this.account) { await this.connect(); return; }
    const nativeAmount = action.kind === 'wrap' || (this.snapshot?.strategy === 'sale' && (action.kind === 'fund' || action.kind === 'create')) ? action.amount : undefined;
    if (nativeAmount && this.snapshot?.wallet && BigInt(nativeAmount) > BigInt(this.snapshot.wallet.eth)) {
      throw new Error('Not enough ETH for this payment. Lower the amount or add ETH to your wallet.');
    }
    const review = await this.client.prepare(this.options.placement, action);
    this.streamConfirmation = action.kind === 'create-stream' ? await this.client.streamConfirmation(review) : undefined;
    this.review = review;
    this.result = undefined;
    this.authorization = undefined;
    return review;
  }
  private async stopStreaming() {
    const preparation = await this.prepare({ kind: 'stop' });
    if (!preparation || this.closed) return;
    this.review = undefined;
    this.busyMessage = 'Confirm in your wallet…';
    this.render();
    await this.submitPrepared(preparation);
  }
  private async submitPrepared(preparation: PreparedAction) {
    let submitted;
    try { submitted = await this.client.submit(preparation); }
    catch (error) {
      if (error instanceof MarkeeError && error.code === 'REVIEW_EXPIRED' && preparation.action.kind !== 'stop') {
        this.busyMessage = 'Refreshing payment details…';
        this.render();
        await this.prepare(preparation.action);
        return;
      }
      this.pending = this.client.pendingOperation(preparation.placement, preparation.transaction.from);
      if (this.pending) { this.review = undefined; this.form = undefined; }
      throw error;
    }
    if (preparation.action.kind === 'edit-message' && this.queuedNameEdit?.markee.toLowerCase() === preparation.action.markee.toLowerCase()) {
      this.queuedNameEdit.afterReviewId = preparation.id;
      if ('hash' in submitted) this.queuedNameEdit.afterHash = submitted.hash;
    }
    this.pending = submitted; this.review = undefined; this.form = undefined; this.result = undefined;
    void this.poll();
  }
  private async continueAfterApproval(preparation: PreparedAction, result: TransactionResult) {
    this.result = undefined;
    this.preparingStream = preparation.action.kind === 'create-stream';
    this.render();
    try {
      await this.reload(undefined, false);
      if (this.closed || this.account?.toLowerCase() !== preparation.transaction.from.toLowerCase()) return;
      await this.prepare(preparation.action, true);
      if (this.review && this.preparingStream) {
        this.approvedStream = { reviewId: this.review.id, explorerUrl: result.explorerUrl };
      }
    } finally {
      this.preparingStream = false;
    }
  }
  private async poll() {
    clearTimeout(this.timer);
    if (!this.pending || this.closed) return;
    const pending = this.pending;
    try {
      const result = 'phase' in pending && pending.safeProposal
        ? await this.client.verifySafeProposal(pending) : await this.client.verifyOperation(pending);
      if (this.closed || this.pending !== pending) return;
      if (result?.status === 'reverted' && 'phase' in pending && pending.mode === 'batch' && pending.phase === 'receipt-submitted') {
        this.error = 'This transaction reverted. The wallet batch is still unresolved; check its activity or verify another hash before trying again.';
        this.render();
        return;
      }
      if (result && result.status !== 'pending' && (result.status === 'confirmed' || !('mode' in pending) || pending.mode === 'direct' || pending.phase === 'batch-submitted')) {
        this.pending = undefined; this.result = result; this.error = '';
        if (result.stage === 'prerequisite' && result.status === 'confirmed') {
          await this.continueAfterApproval(pending.preparation, result);
          this.render(); return;
        }
        await this.reload(undefined, pending.preparation.action.kind !== 'create-stream');
        if (this.closed) return;
        if (this.queuedNameEdit && (this.queuedNameEdit.afterHash === result.hash || this.queuedNameEdit.afterReviewId === pending.preparation.id)) {
          const next = this.queuedNameEdit;
          this.queuedNameEdit = undefined;
          if (result.status === 'confirmed' && this.account?.toLowerCase() === next.account.toLowerCase()) {
            await this.prepare({ kind: 'edit-name', markee: next.markee, name: next.name });
          }
        }
        if (result.status === 'confirmed' && pending.preparation.action.kind === 'create-stream'
          && this.account?.toLowerCase() === pending.preparation.transaction.from.toLowerCase()) {
          const backed = result.createdMarkee ?? this.snapshot?.wallet?.backedMarkee;
          const entry = this.snapshot?.entries.find(entry => entry.address.toLowerCase() === backed?.toLowerCase());
          if (entry) { this.drafts.delete('create'); this.form = { kind: 'stream', entry }; }
        }
        if (result.createdMarkee && this.snapshot?.strategy === 'rent') {
          const entry = this.snapshot.entries.find(entry => entry.address.toLowerCase() === result.createdMarkee!.toLowerCase());
          // Newly created zero-rate entries may not rank in the first page.
          const action = pending.preparation.action;
          if (action.kind === 'create') {
            this.form = { kind: 'stream', entry: entry || { address: result.createdMarkee, owner: pending.preparation.transaction.from, message: action.message, name: action.name, score: '0', totalFunds: '0', aggregateRate: '0', legacyFloor: '0', moderated: false, views: 0 } };
            const amount = this.drafts.get('create')?.amount;
            if (amount) this.drafts.set(this.draftKey(), { amount });
          }
        }
        this.render(); return;
      }
    } catch (error) {
      // A batch that never reached the chain is released by the client; leave the waiting view and say it failed.
      const batchFailed = error instanceof MarkeeError && error.code === 'BATCH_FAILED';
      if (batchFailed && this.pending === pending) this.pending = undefined;
      if (!this.closed && (batchFailed ? !this.pending : this.pending === pending && !('phase' in pending && pending.safeProposal))) this.fail(error);
    }
    if (!this.closed && this.pending && (!('phase' in this.pending) || this.pending.safeProposal || this.pending.phase !== 'submitting')) {
      this.timer = setTimeout(() => void this.poll(), 'phase' in this.pending && this.pending.safeProposal ? 12000 : 5000);
    }
  }
  private verifyExecution() {
    const hash = this.root.querySelector<HTMLInputElement>('[name="recovery-hash"]')?.value ?? '';
    // The task renders immediately, replacing the hash input.
    void this.task(() => this.recoverPending(hash));
  }
  private async restartSafe() {
    const pending = this.pending;
    if (!pending || !('phase' in pending) || !pending.safeProposal || this.restartingSafe !== pending.preparation.id) return;
    this.client.abandonSafeProposal(pending);
    clearTimeout(this.timer);
    this.restartingSafe = undefined;
    this.pending = undefined;
    this.review = undefined;
    this.streamConfirmation = undefined;
    this.approvedStream = undefined;
    this.streamPanelHeight = undefined;
    this.result = undefined;
    this.queuedNameEdit = undefined;
    this.form = undefined;
    this.tab = 'main';
    this.initialSelection = false;
    await this.reload();
  }
  private async recoverPending(hash: string) {
    const pending = this.pending;
    if (!pending || !('phase' in pending)) return;
    const result = await this.client.recoverOperation(pending, hash.trim() as `0x${string}`, false);
    this.pending = this.account ? this.client.pendingOperation(this.options.placement, this.account) : undefined;
    if (result?.status === 'confirmed') {
      if (result.stage === 'prerequisite') await this.continueAfterApproval(pending.preparation, result);
      else { this.result = result; await this.reload(undefined, !pending.safeProposal); }
    } else if (result?.status === 'reverted') {
      this.error = 'The wallet batch reverted. Check its activity before trying again.';
    } else if (result?.status === 'pending') {
      this.error = 'This transaction is still waiting for confirmation.';
    }
  }
  private async applyAdmin(op: AdminOperation) {
    this.authorization = undefined;
    if (this.options.placement.kind === 'platform-community') this.tab = 'community';
    this.adminProcessing = op.status === 'working' || op.status === 'submitted';
    if (op.status === 'complete') { this.adminResult = op.result; await this.reload(); }
    if (op.status === 'failed') throw new Error(op.error || 'Community action failed.');
  }
  private onClick = (event: Event) => {
    const button = (event.target as HTMLElement).closest<HTMLElement>('[data-cmd]');
    if (!button) return;
    const cmd = button.dataset.cmd!;
    if (cmd === 'tip') { const open = button.getAttribute('aria-expanded') === 'true'; button.setAttribute('aria-expanded', String(!open)); return; }
    if (cmd === 'close') { this.close(); return; }
    if (this.busy || this.preparingStream) return;
    if (cmd === 'recover') { this.verifyExecution(); return; }
    if (cmd === 'start-over') {
      if (this.pending && 'phase' in this.pending && this.pending.safeProposal) {
        this.restartingSafe = this.pending.preparation.id;
        this.render();
      }
      return;
    }
    if (cmd === 'keep-waiting') { this.restartingSafe = undefined; this.render(); return; }
    if (cmd === 'confirm-start-over') { void this.task(() => this.restartSafe()); return; }
    if (cmd === 'wallet-recovery' && this.pending) {
      const id = this.pending.preparation.id;
      this.expandedWalletRecovery = this.expandedWalletRecovery === id ? undefined : id;
      this.render();
      return;
    }
    this.captureDraft();
    if (cmd === 'leaderboard') { this.leaderboardOpen = !this.leaderboardOpen; this.render(); return; }
    if (cmd.startsWith('strategy:')) { const strategy = cmd.slice(9); if (strategy === 'sale' || strategy === 'rent') { this.selectedStrategy = strategy; this.render(); } return; }
    if (cmd === 'begin-activation' && this.options.placement.kind === 'platform-community') { this.tab = 'activation'; this.render(); return; }
    if (cmd === 'create') { this.tab = 'main'; this.form = undefined; this.review = undefined; this.render(); return; }
    if (cmd.startsWith('tab:')) { this.tab = cmd.slice(4); this.review = undefined; this.authorization = undefined; this.render(); return; }
    if (cmd === 'back') {
      if (this.review || this.authorization || this.wallets) { this.review = undefined; this.authorization = undefined; this.wallets = undefined; this.reviewAfterConnect = false; }
      else if (this.tab !== 'main') this.tab = 'main';
      else if (this.form?.kind === 'edit') this.form = { kind: this.snapshot!.strategy === 'rent' ? 'stream' : 'fund', entry: this.form.entry };
      else this.form = undefined;
      this.render(); return;
    }
    if (cmd.startsWith('preset:') && this.snapshot) {
      const field = this.root.querySelector<HTMLInputElement>('#amount');
      if (field) {
        const presets = fundingPresets(this.snapshot, this.form?.entry);
        field.value = exact((cmd === 'preset:min' ? presets.minimum : presets.boost).toString());
        this.captureDraft(); this.updateFields();
      }
      return;
    }
    if (cmd === 'balance:wrap' || cmd === 'balance:unwrap') { this.balanceMode = cmd.slice(8) as 'wrap' | 'unwrap'; this.drafts.delete('wallet'); this.render(); return; }
    if (cmd.startsWith('balance-percent:')) {
      const input = this.root.querySelector<HTMLInputElement>('form[data-form="balance"] #amount');
      const available = this.balanceMode === 'wrap' ? this.snapshot?.wallet?.eth : this.snapshot?.wallet?.ethx;
      if (input && available) {
        const reserve = this.balanceMode === 'wrap' ? 10n ** 15n : 0n;
        const spendable = BigInt(available) > reserve ? BigInt(available) - reserve : 0n;
        input.value = exact((spendable * BigInt(cmd.slice(16)) / 100n).toString());
        this.captureDraft(); this.updateFields();
      }
      return;
    }
    if (cmd.startsWith('form:')) {
      const [, kind, address] = cmd.split(':');
      const entry = this.snapshot?.entries.find(r => r.address === address);
      if (entry) { this.form = { kind: kind as FormState['kind'], entry }; this.tab = 'main'; }
      this.render(); return;
    }
    if (cmd === 'edit-message-warning') { this.pendingMessage = undefined; this.render(); this.root.querySelector<HTMLTextAreaElement>('[name="message"]')?.focus(); return; }
    if (cmd === 'retry-message' && this.pendingMessage) {
      const pending = this.pendingMessage;
      if (pending.action.kind === 'create' || pending.action.kind === 'create-stream' || pending.action.kind === 'edit-message') { const message = pending.action.message; void this.task(async () => { this.messageCheck = await this.checkMessage(message); }); }
      return;
    }
    if (cmd === 'continue-message' && this.pendingMessage) {
      const pending = this.pendingMessage; this.pendingMessage = undefined;
      if (pending.card && pending.action.kind === 'create') {
        this.approvedMessage = pending.action.message; this.render(); this.root.querySelector<HTMLButtonElement>('[data-cmd="card"]')?.click();
      } else void this.task(async () => { await this.prepare(pending.action, true); });
      return;
    }
    if (cmd === 'card' && this.hostedEligible() && this.cardAvailable) {
      this.captureDraft();
      const form = this.root.querySelector<HTMLFormElement>('#markee-action');
      if (!form || !form.reportValidity()) return;
      const fields = new FormData(form);
      let action: Action;
      try {
        const amount = parseEth(String(fields.get('amount') || ''));
        action = this.form?.kind === 'fund' ? { kind: 'fund', markee: this.form.entry.address, amount } : this.creationAction(String(fields.get('message') || ''), String(fields.get('name') || ''), String(fields.get('amount') || ''));
      } catch (error) { this.error = (error as Error).message; this.render(); return; }
      if ((action.kind === 'create' || action.kind === 'create-stream') && this.approvedMessage !== action.message) {
        if (this.checkedMessage !== action.message || !this.messageCheck) {
          const candidate = action;
          void this.task(async () => { this.messageCheck = await this.checkMessage(candidate.message); this.checkedMessage = candidate.message; this.pendingMessage = { action: candidate, card: true }; });
          return;
        }
        if (this.messageCheck.enabled && this.messageCheck.state !== 'pass') { this.pendingMessage = { action, card: true }; this.render(); return; }
      }
      this.approvedMessage = undefined;
      // Start synchronously from the gesture so mobile browsers can open the popup.
      const payment = openHostedCheckout(this.client, this.options.placement, action);
      void this.task(async () => {
        const result = await payment;
        if (result.status !== 'confirmed') throw new Error('Payment was not confirmed.');
        this.result = result;
        this.client.options.onEvent?.({ type: 'confirmed', hash: result.hash });
        await this.reload();
      });
      return;
    }
    void this.task(async () => {
      if (cmd === 'connect') await this.connect();
      else if (cmd === 'connect-review') await this.connectAndReview();
      else if (cmd.startsWith('wallet:')) { await this.client.connect(this.wallets![Number(cmd.slice(7))].provider); this.wallets = undefined; await this.reload(); if (this.account) this.continueToReview(); }
      else if (cmd === 'refresh') await this.reload();
      else if (cmd === 'accept-admin' && this.options.placement.kind === 'platform-community' && this.snapshot?.board) {
        await this.client.acceptPlatformAdmin(this.options.placement, this.snapshot.board);
        await this.reload();
      }
      else if (cmd === 'check-platform-admin' && this.options.placement.kind === 'platform-community' && this.account) {
        const status = await this.client.platformAdminStatus(this.options.placement, this.account);
        if (status === 'reverted') throw new Error('Board ownership acceptance reverted. Review the transaction before retrying.');
        if (status === 'pending') this.error = 'Board ownership acceptance is still pending. Do not send another transaction.';
        await this.reload();
      }
      else if (cmd === 'more') await this.reload(this.snapshot?.nextOffset ?? undefined);
      else if (cmd === 'send' && this.review) await this.submitPrepared(this.review);
      else if (cmd === 'stop') await this.stopStreaming();
      else if (cmd === 'check') await this.poll();
      else if (cmd === 'withdraw-buffer' || cmd === 'settle') await this.prepare({ kind: cmd });
      else if (cmd.startsWith('claim-refund:') || cmd.startsWith('connect-refund:') || cmd.startsWith('claim-top:')) {
        const [kind, markee] = cmd.split(':'); await this.prepare({ kind, markee } as Action);
      } else if (cmd === 'activate' || cmd === 'claim') {
        const placement = this.options.placement;
        if (placement.kind === 'board' || !this.account) return;
        const account = this.account;
        if (placement.kind === 'platform-community') {
          if (cmd !== 'activate') return;
          const beneficiary = this.baseBeneficiary.trim();
          if (!validBaseBeneficiary(beneficiary)) throw new Error('Enter a valid, nonzero Base beneficiary address.');
          const allowed = this.allowedStrategies();
          const strategy = allowed.includes(this.selectedStrategy) ? this.selectedStrategy : allowed[0];
          this.authorization = { kind: 'platform-activate', account, value: await this.client.authorizePlatform(placement, strategy, beneficiary as Address) };
        } else this.authorization = { kind: cmd, account, value: await this.client.authorize(placement, cmd) };
        this.review = undefined;
      } else if (cmd === 'sign' && this.authorization) {
        const auth = this.authorization;
        try { await this.applyAdmin(await (auth.kind === 'platform-activate' && this.options.placement.kind === 'platform-community'
          ? this.client.executePlatformAuthorization(this.options.placement, auth.value, auth.account)
          : this.client.executeAuthorization(auth.kind as 'activate' | 'claim', auth.value, auth.account))); }
        finally { if (this.client.pendingAuthorization()) { this.authorization = undefined; this.adminProcessing = true; } }
      } else if (cmd === 'admin-check') {
        await this.applyAdmin(await this.client.resumeAuthorization());
      } else if (cmd === 'bridge' && this.adminResult) {
        const result = await this.client.bridgeStatus(this.adminResult.bridgeProtocol || 'none', this.adminResult.transactionHash, this.snapshot!.chainId, this.options.placement.chainId);
        this.error = `Treasury transfer status: ${result.status.replace(/_/g, ' ')}.`;
      }
    });
  };
  /** Without a wallet, submitting does what the footer's Review Payment does: hosted checkout, or (For Rent) connect then review. */
  private submitWithoutWallet() {
    this.root.querySelector<HTMLButtonElement>('[data-cmd="card"]:not(:disabled), [data-cmd="connect-review"]')?.click();
  }
  private creationAction(message: string, name: string, amount: string): Action {
    if (this.snapshot?.strategy === 'rent' && this.snapshot.features?.createAndStream === true && BigInt(this.snapshot.wallet?.flowRate ?? '0') === 0n)
      return { kind: 'create-stream', message, name, monthlyAmount: parseEth(amount) };
    return { kind: 'create', message, name, ...(this.snapshot?.strategy === 'sale' ? { amount: parseEth(amount, true) } : {}) };
  }
  private onSubmit = (event: Event) => {
    event.preventDefault(); if (this.busy || this.preparingStream) return;
    const form = event.target as HTMLFormElement;
    if (form.dataset.form === 'wallet-recovery') {
      this.verifyExecution();
      return;
    }
    if (!this.account) { this.submitWithoutWallet(); return; }
    this.captureDraft();
    const fields = new FormData(form);
    const value = (key: string) => String(fields.get(key) || '');
    void this.task(async () => {
      if (form.dataset.form === 'create') {
        if (this.snapshot?.strategy === 'rent') parseEth(value('amount'));
        await this.prepare(this.creationAction(value('message'), value('name'), value('amount')));
      }
      else if (form.dataset.form === 'balance') await this.prepare({ kind: this.balanceMode, amount: parseEth(value('amount')) });
      else if (this.form) {
        const { kind, entry } = this.form;
        if (kind === 'fund') await this.prepare({ kind, markee: entry.address, amount: parseEth(value('amount')) });
        else if (kind === 'stream') await this.prepare({ kind, markee: entry.address, monthlyAmount: parseEth(value('amount')) });
        else {
          const message = value('message'), name = value('name');
          const messageChanged = message !== entry.message, nameChanged = name !== entry.name;
          if (!messageChanged && !nameChanged) throw new Error('Change your message or display name before reviewing.');
          this.queuedNameEdit = messageChanged && nameChanged && this.account ? { markee: entry.address, account: this.account, name } : undefined;
          if (messageChanged) await this.prepare({ kind: 'edit-message', markee: entry.address, message });
          else await this.prepare({ kind: 'edit-name', markee: entry.address, name });
        }
      }
    });
  };
  private draftKey() { return this.tab !== 'main' ? this.tab : this.form ? `${this.form.kind}:${this.form.entry.address}` : 'create'; }
  private captureDraft() {
    const form = this.root.querySelector<HTMLFormElement>('form:not([data-form="wallet-recovery"])');
    if (form) this.drafts.set(this.draftKey(), Object.fromEntries([...new FormData(form)].map(([k, v]) => [k, String(v)])));
  }
  private onKey = (event: Event) => {
    const key = event as KeyboardEvent;
    if (key.key === 'Escape') { key.preventDefault(); this.close(); }
    if (key.key !== 'Tab' || this.host.style.visibility === 'hidden') return;
    const focusable = [...this.root.querySelectorAll<HTMLElement>('button:not(:disabled),a[href],input,textarea,select')];
    const first = focusable[0], last = focusable[focusable.length - 1];
    if (key.shiftKey && this.root.activeElement === first) { key.preventDefault(); last?.focus(); }
    else if (!key.shiftKey && this.root.activeElement === last) { key.preventDefault(); first?.focus(); }
  };
  private messageWarningHtml() {
    const passed = this.messageCheck?.state === 'pass';
    const unavailable = !this.messageCheck || this.messageCheck.state === 'unavailable';
    const icon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true" focusable="false"><path d="M12 3 2 21h20L12 3Z" stroke-linejoin="round"/><path d="M12 9v5m0 3v1"/></svg>';
    const notice = passed ? '<h2>Message checked</h2><p>Continue to Markee to complete your payment.</p>'
      : `<div class="moderation-warning"><h2 class="moderation-warning-title">${icon}${unavailable ? 'Moderation check unavailable' : 'Your message may be hidden'}</h2>${!unavailable && this.messageCheck?.reason ? `<p>${e(this.messageCheck.reason)}</p>` : ''}<p>${unavailable ? 'We could not check this message. Your published message may be hidden.' : 'Edit your message to avoid it being hidden, or choose to continue anyway.'}</p></div>`;
    return `<section role="${passed ? 'status' : 'alert'}">${notice}<div class="row moderation-warning-actions">${btn('edit-message-warning', 'Edit message', passed ? '' : 'primary')}${btn('retry-message', 'Retry')}${btn('continue-message', passed ? 'Continue to Markee' : 'Continue anyway', passed ? 'primary' : '')}</div></section>`;
  }
  private field(name: string, label: string, initial = '', hint = '', textarea = false) {
    const limit = name === 'message' ? this.snapshot?.maxMessageBytes : name === 'name' ? this.snapshot?.maxNameBytes : undefined;
    const attrs = `${name === 'name' ? '' : 'required'} ${limit === undefined ? '' : `data-byte-limit="${limit}"`}${hint ? ` aria-describedby="${name}-hint"` : ''}`;
    return `<div class="field"><label for="${name}">${label}${limit === undefined ? '' : `<span class="field-count" aria-hidden="true" data-count-for="${name}"></span>`}</label>${textarea ? `<textarea id="${name}" name="${name}" ${attrs} placeholder="Your message on the sign">${e(initial)}</textarea>` : `<input id="${name}" name="${name}" ${name === 'amount' ? 'inputmode="decimal"' : ''} value="${e(initial)}" ${attrs}>`}${name === 'message' ? '<p class="moderation-warning moderation-warning-inline" data-message-check role="status"></p>' : ''}${hint ? `<small id="${name}-hint">${hint}</small>` : ''}</div>`;
  }
  private streamSteps(review: PreparedAction): { label: string; html: string } {
    if (this.streamConfirmation === 'safe') {
      return { label: 'Propose Safe transaction', html: `<section class="stream-next-steps">
        <strong>What happens next</strong>
        <ol>
          <li>Confirm the proposal in your wallet.</li>
          <li>Sign and execute it in Safe to create your Markee and start streaming.</li>
        </ol>
        ${review.prerequisites?.length ? `<p>${e(RABBY_MULTISEND_PREVIEW_NOTE)}</p>` : ''}
        ${review.prerequisites?.length ? `<p>${link('https://help.safe.global/articles/6643739210-how-to-connect-a-safe-to-a-dapp-using-walletconnect', 'Pair with Safe Wallet')} to review the approvals and stream together.</p>` : ''}
      </section>` };
    }
    if (this.streamConfirmation === 'batch') {
      return { label: 'Confirm in wallet', html: review.prerequisites?.length ? '<section class="review-callout"><strong>One wallet confirmation</strong><p>Your wallet can approve streaming, create your Markee, and start the stream in one batch.</p></section>' : '' };
    }
    if (review.prerequisites?.length) {
      const direct = this.streamConfirmation === 'direct';
      const title = direct ? 'Two wallet confirmations required' : 'Wallet confirmations';
      return { label: direct ? 'Approve streaming · 1 of 2' : 'Continue in wallet', html: `<section class="review-callout"><strong>${title}</strong>${direct ? '' : '<p>If your wallet can batch these actions, it may show one confirmation. Otherwise follow these two steps.</p>'}<ol><li>Approve the stream and its refundable ETHx buffer.</li><li>Confirm again to create your Markee and start streaming.</li></ol></section>` };
    }
    if (this.approvedStream?.reviewId === review.id) {
      return { label: 'Create & start stream · 2 of 2', html: `<section class="review-callout"><strong>Step 2 of 2 · Create your Markee and start streaming</strong><p>Streaming approval confirmed. ${link(this.approvedStream.explorerUrl, 'View approval receipt')}.</p></section>` };
    }
    return { label: 'Create Markee & start stream', html: '' };
  }
  private reviewHtml() {
    const review = this.review!, action = review.action;
    const editingMessage = action.kind === 'edit-message';
    const editingName = action.kind === 'edit-name';
    const selected = 'markee' in action ? this.snapshot?.entries.find(entry => entry.address.toLowerCase() === action.markee.toLowerCase()) : undefined;
    const reviewEntry = action.kind === 'create' || action.kind === 'create-stream' || action.kind === 'edit-message' ? undefined : this.form ? this.form.entry : selected;
    // The user's own new text is shown as is; an existing entry goes through entryMessageHtml so a
    // pending moderation check shows the loading bars and a hidden message stays hidden.
    const messageHtml = action.kind === 'create' || action.kind === 'create-stream' || action.kind === 'edit-message' ? `<p class="message">${e(action.message)}</p>`
      : reviewEntry ? this.entryMessageHtml(reviewEntry) : '';
    const value = BigInt(review.transaction.value);
    const streamingPayment = action.kind === 'stream' || action.kind === 'create-stream';
    const paying = streamingPayment ? `${exact(action.monthlyAmount)} ETHx/mo`
      : action.kind === 'fund' || action.kind === 'create' && value > 0n ? `${formatEth(value.toString())} ETH` : null;
    const payment = paying !== null;
    const rows = payment ? [
      ['Paying', paying],
      ...((action.kind === 'stream' || action.kind === 'create-stream') && value > 0n ? [['Depositing now', `${formatEth(value.toString())} ETH`]] : []),
      ['Estimated network fee', `${formatEth(review.review.estimatedGasCost)} ETH`],
      ["You'll earn", review.review.estimatedTokens !== undefined ? `${formatEth(review.review.estimatedTokens, 4)} ${(action.kind === 'stream' || action.kind === 'create-stream') ? 'MARKEE/month (estimated)' : 'MARKEE (estimated)'}` : this.snapshot?.revnetEnabled ? (action.kind === 'stream' || action.kind === 'create-stream') ? 'MARKEE while winning' : 'MARKEE to your wallet' : 'No MARKEE on this board'],
    ] : [
      ['Action', review.review.title],
      ['Estimated network fee', `${formatEth(review.review.estimatedGasCost)} ETH`],
    ];
    const context = review.review.lines.filter(line => !/^(Message: |Name: |Native ETH sent: |Network: |Recipient: )/.test(line));
    const summary = rows.map(([label, amount]) => `<div class="review-row"><span>${e(label)}</span><strong>${e(amount)}</strong></div>`).join('');
    const calloutTitle = streamingPayment ? 'How your stream works'
      : action.kind === 'fund' ? 'Funding keeps the current message owner'
      : action.kind === 'create' && payment ? review.review.title
      : 'Review this wallet action';
    const streamNotes = [
      'Your stream continues until you stop it.',
      'Anyone can outbid your message.',
      'If you are connected to the refund pool, it offsets rent while your message is not winning.',
    ];
    const calloutBody = streamingPayment
      ? `<ul>${streamNotes.map(note => `<li>${e(note)}</li>`).join('')}</ul>`
      : `<p>${e(review.review.reward)}</p>`;
    const explorer = review.transaction.chainId === 8453 ? 'https://basescan.org' : review.transaction.chainId === 11155111 ? 'https://sepolia.etherscan.io' : null;
    const addressRow = (label: string, address?: string | null) => `<div class="review-row"><span>${e(label)}</span>${address ? explorer ? `<a class="review-address mono" href="${explorer}/address/${e(address)}" target="_blank" rel="noopener noreferrer" title="${e(address)}" aria-label="${e(label)}: ${e(address)} (opens in new tab)">${e(shortAddress(address))}<svg aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 3h7v7M21 3 10 14M10 3H3v18h18v-7"/></svg></a>` : `<strong class="mono">${e(shortAddress(address))}</strong>` : '<strong>Unavailable</strong>'}</div>`;
    const routing = review.review.paymentRouting;
    const splitDescription = streamingPayment ? 'winning rent' : 'payment';
    const paymentDetails = payment ? `${routing?.beneficiary ? `${addressRow(`Markee beneficiary${routing.beneficiaryBps === undefined ? '' : ` · ${routing.beneficiaryBps / 100}% of ${splitDescription}`}`, routing.beneficiary)}<p class="meta">Set by this board’s owner to receive its share of payments.</p>` : ''}${routing?.revnetTerminal ? `${addressRow(`RevNet terminal${routing.revnetBps === undefined ? '' : ` · ${routing.revnetBps / 100}% of ${splitDescription}`}`, routing.revnetTerminal)}<p class="meta">This share funds the Markee Cooperative token issuance contract.</p>` : ''}${review.review.streamDetails ? `<div class="review-row"><span>Precise stream rate</span><strong>${e(exact(review.review.streamDetails.effectiveMonthlyWei))} ETHx/mo</strong></div><div class="review-row"><span>Refundable buffer added</span><strong>${e(formatEth(review.review.streamDetails.bufferTopUpWei))} ETHx</strong></div>` : ''}` : '';
    return `<div class="payment-review">${review.review.moderation?.enabled && review.review.moderation.state !== 'pass' ? `<p class="moderation-warning moderation-warning-inline" role="alert">${e(review.review.moderation.reason || 'Moderation check unavailable')} Your published message may be hidden.</p>` : ''}${messageHtml ? `<section class="review-message" aria-label="${editingMessage ? 'New Message' : 'Markee message'}">${messageHtml}</section>` : ''}${editingName ? `<div class="review-row"><span>New display name</span><strong>${e(action.name || 'None')}</strong></div>` : ''}<section class="review-summary" aria-label="${payment ? 'Payment summary' : 'Action summary'}">${summary}</section>${action.kind === 'create-stream' ? this.streamSteps(review).html : ''}${editingMessage ? '<p class="meta review-note">This update changes the message everyone sees once confirmed.</p>' : editingName ? '<p class="meta review-note">This update changes the display name once confirmed.</p>' : `<section class="review-callout"><strong>${e(calloutTitle)}</strong>${calloutBody}</section>`}<details class="review-details"><summary>Transaction details</summary><div class="review-row"><span>Network</span><strong>${e(this.snapshot?.chainId === 8453 ? 'Base' : this.snapshot?.chainId === 11155111 ? 'Sepolia testnet' : String(review.transaction.chainId))}</strong></div>${paymentDetails}${addressRow('Leaderboard contract', this.snapshot?.board)}${editingMessage ? `<div class="review-row"><span>New Message</span><strong>${e(action.message)}</strong></div>` : ''}${editingName ? `<div class="review-row"><span>New display name</span><strong>${e(action.name || 'None')}</strong></div>` : ''}${payment ? `${context.map(line => `<p>${e(line)}</p>`).join('')}` : ''}<p>This review expires in 5 minutes. Your wallet shows the final network fee.</p></details></div>`;
  }
  private authorizationHtml() {
    const auth = this.authorization!, message = auth.value.typedData.message;
    const beneficiaryNote = String(message.strategy) === '1'
      ? 'For Sale transfers native ETH on Base to this beneficiary. Confirm it can receive ETH transfers.'
      : 'For Rent streams ETHx on Base to this beneficiary. Confirm it can receive a Superfluid ETHx stream.';
    return `<div class="eyebrow">Community authorization</div><h2>${auth.kind === 'claim' ? 'Claim community revenue' : 'Activate this community’s Markee'}</h2><p>A signed authorization lets Markee’s operator execute this action after checking your current community rights.</p><div class="card stack">${['registryCommunity', 'recipient', 'beneficiary', 'activator', 'leaderboardFactory', 'communityKey', 'factory', 'strategy'].filter(k => message[k] !== undefined).map(k => `<div class="meta">${e(k === 'beneficiary' ? 'Base beneficiary' : k)}<br><strong class="mono">${e(String(message[k]))}</strong></div>`).join('')}${['claimAmount', 'gasCost', 'maxFeeAmount'].filter(k => message[k] !== undefined).map(k => `<div class="stat"><span>${k === 'claimAmount' ? 'Revenue' : k === 'gasCost' ? 'Keeper network fee' : 'Maximum bridge fee'}</span><strong>${formatEth(String(message[k]))} ETH</strong></div>`).join('')}</div><p class="note">${auth.kind === 'claim' ? 'Revenue is sent to the community treasury. Bridged claims remain pending until destination delivery is confirmed.' : auth.kind === 'platform-activate' ? `${beneficiaryNote} The board owner may need to accept admin on Base.` : 'This creates one community board and its revenue vault on Base.'}</p>`;
  }
  private entryMessage(entry: Entry) {
    return entry.moderated === false ? entry.message : entry.moderation?.state === 'soft-flagged' ? entry.moderation?.reason || 'This message is hidden by automatic moderation.' : 'This message is hidden by moderation.';
  }
  private entryMessageHtml(entry: Entry) {
    if (entry.unapproved) return '<p class="message moderation-placeholder" role="status">Message not approved.</p>';
    if (entry.moderated === null || entry.moderated === undefined) return '<p class="message moderation-placeholder" role="status">Message unavailable. Moderation could not be checked.</p>';
    return `<p class="message${entry.moderated === false ? '' : ' moderation-placeholder'}">${e(this.entryMessage(entry))}</p>`;
  }
  private entriesHtml() {
    const s = this.snapshot!;
    const ranked = [...s.entries].sort((a, b) => BigInt(a.score) > BigInt(b.score) ? -1 : BigInt(a.score) < BigInt(b.score) ? 1 : 0);
    const entries = [...ranked.filter(entry => entry.owner.toLowerCase() === this.account?.toLowerCase()), ...ranked.filter(entry => entry.owner.toLowerCase() !== this.account?.toLowerCase())];
    const count = this.messageCount ?? boardMessageCount(s);
    const w = s.wallet;
    return `<section class="leaderboard" aria-label="Markee leaderboard">${btn('leaderboard', `<span>Leaderboard</span><span class="leaderboard-meta"><span class="pill count-badge">${count.toLocaleString()} ${count === 1 ? 'message' : 'messages'}</span><span class="chevron" aria-hidden="true">${this.leaderboardOpen ? '⌃' : '⌄'}</span></span>`, 'leaderboard-toggle', `aria-expanded="${this.leaderboardOpen}" aria-controls="markee-leaderboard"`)}${this.leaderboardOpen ? `<div class="leaderboard-list" id="markee-leaderboard">${entries.map(entry => {
      const own = entry.owner.toLowerCase() === this.account?.toLowerCase();
      const top = entry.address.toLowerCase() === s.top?.toLowerCase();
      const selected = entry.address.toLowerCase() === this.form?.entry.address.toLowerCase();
      const fundLabel = selected ? 'Selected' : s.strategy === 'rent' ? w?.backedMarkee?.toLowerCase() === entry.address.toLowerCase() && BigInt(w?.flowRate ?? '0') > 0n ? 'Change Bid' : 'Add to This Bid' : 'Fund';
      return `<article class="leaderboard-entry ${top ? 'winner' : ''} ${selected ? 'selected-entry' : ''}"><div class="grow">${this.entryMessageHtml(entry)}<div class="row entry-caption">${own ? '<span class="meta">Yours</span>' : ''}${entry.moderated === false && entry.name ? `<span class="name">${e(entry.name)}</span>` : ''}${top ? '<span class="pill winner-badge">Winner</span>' : ''}</div></div><div class="entry-funding"><div class="meta mono">${s.strategy === 'rent' ? `${roundedBid(BigInt(entry.score) * MONTH)} ETH/mo` : `${formatEth(entry.totalFunds)} ETH`}</div><span class="meta">${entry.views === null ? 'Views unavailable' : `${entry.views.toLocaleString()} views`}</span>${btn(`form:${s.strategy === 'sale' ? 'fund' : 'stream'}:${entry.address}`, fundLabel, `compact ${selected ? 'primary' : ''}`, `aria-pressed="${selected}" aria-label="${fundLabel} message ${shortAddress(entry.address)}"`)}</div></article>`;
    }).join('') || '<p class="empty">No Markees yet. Create the first one.</p>'}${s.strategy === 'rent' && s.rankedTop && s.rankedTop.toLowerCase() !== s.top?.toLowerCase() ? `<p class="note">The ranking has changed. ${btn(`claim-top:${s.rankedTop}`, 'Refresh winner', 'compact')}</p>` : ''}${s.nextOffset !== null ? btn('more', 'Browse more messages', 'full') : ''}</div>` : ''}</section>`;
  }
  private selectedMessageHtml(entry: Entry) {
    const s = this.snapshot!, w = s.wallet;
    const own = entry.owner.toLowerCase() === this.account?.toLowerCase();
    const owned = s.entries.find(item => item.owner.toLowerCase() === this.account?.toLowerCase());
    const top = entry.address.toLowerCase() === s.top?.toLowerCase();
    const backing = entry.address.toLowerCase() === w?.backedMarkee?.toLowerCase() && BigInt(w?.flowRate ?? '0') > 0n;
    return `<section class="message-card ${top ? 'winner' : ''}"><div class="row between"><span class="eyebrow">${own ? 'Your Message' : 'Message You’re Funding'}</span>${top ? '<span class="pill winner-badge">Winner</span>' : ''}</div>${this.entryMessageHtml(entry)}${entry.moderated === false && entry.name ? `<p class="name">${e(entry.name)}</p>` : ''}<div class="row message-tools">${own ? btn(`form:edit:${entry.address}`, 'Edit Your Message', 'text-button') : ''}${!own && owned ? btn(`form:${s.strategy === 'rent' ? 'stream' : 'fund'}:${owned.address}`, 'Go Back', 'text-button') : ''}${btn('create', 'Buy a New Message', 'text-button')}${s.strategy === 'rent' && this.account && entry.address.toLowerCase() === w?.backedMarkee?.toLowerCase() && BigInt(w?.poolClaimable ?? '0') > 0n ? btn(`claim-refund:${entry.address}`, 'Collect refund', 'text-button') : ''}</div><div class="message-stats">${s.strategy === 'rent' ? `<span class="meta">${!this.account ? 'Live message ranking' : backing ? top ? '● Active stream' : w?.poolConnected ? '● Stream refunded while not the winner' : '● Connect your refund pool in Deposit manager' : 'No active stream from your wallet to this message'}</span><div class="stats-grid"><div><span class="stat-label">Winning Bid</span><strong>${roundedBid(BigInt(entry.score) * MONTH)} ETH/mo</strong></div>${this.account ? `<div><span class="stat-label">Your Bid</span><strong>${roundedBid(backing ? BigInt(w!.flowRate) * MONTH : 0n)} ETH/mo</strong></div>` : ''}${w ? `<div><span class="stat-label">ETHx Deposit Balance</span><strong>${formatEth(w.ethx)} ETHx</strong></div><div><span class="stat-label">Deposit Remaining</span><strong title="Across all of your ETHx flows">${w.runwaySeconds === null ? 'No net outflow' : `${(Number(w.runwaySeconds) / 86400).toFixed(1)} days`}</strong></div>` : ''}</div>${BigInt(entry.legacyFloor) > 0n ? `<p class="meta">Ranking includes a decaying legacy floor of ${formatEth((BigInt(entry.legacyFloor) * MONTH).toString())} ETH/mo.</p>` : ''}` : `<div class="stats-grid"><div><span class="stat-label">Total funded</span><strong>${formatEth(entry.totalFunds)} ETH</strong></div><div><span class="stat-label">Views</span><strong>${entry.views === null ? 'Unavailable' : entry.views.toLocaleString()}</strong></div></div>`}</div></section>`;
  }
  private fundingHtml(entry?: Entry) {
    const s = this.snapshot!, w = s.wallet, rent = s.strategy === 'rent';
    const presets = fundingPresets(s, entry);
    const backing = !!entry && entry.address.toLowerCase() === w?.backedMarkee?.toLowerCase();
    const current = rent && backing ? BigInt(w!.flowRate) * MONTH : 0n;
    const defaultAmount = BigInt(s.minimum) > presets.minimum ? BigInt(s.minimum) : presets.minimum;
    const existingWinner = rent && backing && entry?.address.toLowerCase() === s.top?.toLowerCase() && current > 0n;
    const initial = rent ? existingWinner ? current : presets.boost : current > defaultAmount ? current : defaultAmount;
    const minimum = !rent && entry ? 1n : BigInt(s.minimum);
    const minHelp = rent ? 'Minimum bid amount. Your payment will not stream unless all higher bids are cancelled.' : 'Minimum additional payment for this message.';
    const boostHelp = presets.double ? rent ? 'Double your current bid.' : 'Double your current payment.' : 'Amount needed to take the top spot and have your message featured.';
    return `<section class="funding-card"><label for="amount">${rent ? 'Monthly bid' : 'Payment amount'}</label><div class="amount-row"><div class="amount-value"><input id="amount" name="amount" inputmode="decimal" value="${e(rent ? roundedBid(initial) : exact(initial.toString()))}" required aria-describedby="amount-hint"><span class="mono">${rent ? 'ETHx/mo' : 'ETH'}</span></div><div class="amount-presets">${btn('preset:min', 'MIN', 'compact mono', `aria-label="MIN: ${e(minHelp)}" data-tip="${e(minHelp)}"`)}${btn('preset:boost', presets.double ? '2×' : 'WIN', 'compact mono', `aria-label="${presets.double ? '2×' : 'WIN'}: ${e(boostHelp)}" data-tip="${e(boostHelp)}"`)}</div></div><div class="funding-caption"><span id="amount-hint">Minimum ${ceilToTwoSignificant(minimum.toString())} ${rent ? 'ETH/mo' : 'ETH'}</span>${rent ? `<span data-wallet-balance>${w ? BigInt(w.ethx) > 0n ? `ETHx Balance ${formatEth(w.ethx)}` : `ETH Balance ${formatEth(w.eth)}` : 'Paid in ETHx'}${infoTip('Markee uses Superfluid for payment streaming. Deposit ETH to get ETHx you can use for payments.')}</span>` : this.account && w ? `<span data-wallet-balance>Balance ${formatEth(w.eth)} ETH</span>` : ''}</div>${rent ? this.account && w ? `<div class="funding-tools">${btn('tab:wallet', 'Deposit manager →', 'text-button')}<span class="meta runway">${w.runwaySeconds != null ? `${(Number(w.runwaySeconds) / 86400).toFixed(1)} days${infoTip('Based on your balance and all wallet ETHx flows. Add ETHx in Deposit Manager to extend it.')}` : `${formatEth(w.ethx)} ETHx${infoTip('If your ETHx balance does not cover this rate, your first transaction deposits ETH as ETHx.')}`}</span></div>` : '' : `<div class="funding-tools">${this.account ? btn('tab:wallet', 'Wallet & rewards →', 'text-button') : ''}<span class="meta">One-time payment</span></div>`}</section>${rent ? '' : `<p class="meta funding-hint">${entry ? 'Adding funds keeps the current message owner.' : 'The paying wallet will own this message.'} Shortcuts use the loaded ranking; positions can change.</p>`}`;
  }
  private formHtml() {
    const s = this.snapshot!, form = this.form;
    const approvalHint = s.requireApproval ? 'This Markee reviews messages before purchase. Request approval on markee.xyz first, or your message will stay hidden.' : '';
    if (form?.kind === 'edit') return `<form id="markee-action" data-form="entry"><section class="message-card editor-card"><div class="eyebrow">Your Message</div>${this.field('message', 'Your Message', form.entry.message, approvalHint, true)}${this.field('name', 'Display Name (optional)', form.entry.name, 'Show people who wrote this.')}</section></form>`;
    return `<form id="markee-action" data-form="${form ? 'entry' : 'create'}">${form ? this.selectedMessageHtml(form.entry) : `<section class="message-card editor-card">${this.field('message', 'Your Message', '', approvalHint, true)}${this.field('name', 'Display Name (optional)', '', 'Show people who wrote this.')}</section>`}${this.fundingHtml(form?.entry)}</form>`;
  }
  private updateFields() {
    const beneficiary = this.root.querySelector<HTMLInputElement>('#base-beneficiary');
    if (beneficiary) {
      const valid = validBaseBeneficiary(beneficiary.value);
      beneficiary.setCustomValidity(valid ? '' : 'Enter a valid, nonzero Base address.');
      const activate = this.root.querySelector<HTMLButtonElement>('button[data-cmd="activate"]');
      if (activate) activate.disabled = this.busy || !valid;
    }
    for (const field of this.root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('[data-byte-limit]')) {
      const limit = Number(field.dataset.byteLimit);
      const bytes = new TextEncoder().encode(field.value).length;
      field.setCustomValidity(bytes > limit ? `Use at most ${limit} UTF-8 bytes.` : '');
      const count = this.root.querySelector(`[data-count-for="${field.name}"]`);
      if (count) count.textContent = `${bytes}/${limit}`;
    }
    const amount = this.root.querySelector<HTMLInputElement>('#markee-action #amount');
    if (amount && this.snapshot) {
      const presets = fundingPresets(this.snapshot, this.form?.entry);
      let value: bigint | undefined;
      try { value = BigInt(parseEth(amount.value, this.snapshot.strategy === 'sale')); } catch { /* Keep draft text while typing. */ }
      const insufficient = !!this.account && this.snapshot.strategy === 'sale' && !!this.snapshot.wallet
        && value !== undefined && value > BigInt(this.snapshot.wallet.eth);
      this.root.querySelector('[data-wallet-balance]')?.classList.toggle('danger', insufficient);
      const reviewButton = this.root.querySelector<HTMLButtonElement>('button[form="markee-action"]');
      const tooltip = this.root.querySelector<HTMLElement>('#balance-tooltip');
      const wrapper = this.root.querySelector<HTMLElement>('.review-action');
      if (reviewButton) {
        reviewButton.disabled = this.busy || insufficient;
        if (insufficient) reviewButton.setAttribute('aria-describedby', 'balance-tooltip');
        else reviewButton.removeAttribute('aria-describedby');
      }
      if (tooltip) tooltip.hidden = !insufficient;
      if (wrapper) {
        wrapper.classList.toggle('insufficient', insufficient);
        if (insufficient) {
          wrapper.tabIndex = 0;
          wrapper.setAttribute('aria-label', 'Review payment unavailable: not enough ETH.');
          wrapper.setAttribute('aria-describedby', 'balance-tooltip');
        } else {
          wrapper.removeAttribute('tabindex');
          wrapper.removeAttribute('aria-label');
          wrapper.removeAttribute('aria-describedby');
        }
      }
      const minimum = this.snapshot.strategy === 'sale' && this.form ? 1n : BigInt(this.snapshot.minimum);
      amount.setCustomValidity(value === undefined ? 'Enter a valid ETH amount.' : value < minimum ? `Use at least ${ceilToTwoSignificant(minimum.toString())} ETH${this.snapshot.strategy === 'rent' ? ' per month' : ''}.` : '');
      this.root.querySelector('[data-cmd="preset:min"]')?.setAttribute('aria-pressed', String(value === presets.minimum && presets.minimum !== presets.boost));
      this.root.querySelector('[data-cmd="preset:boost"]')?.setAttribute('aria-pressed', String(value === presets.boost));
    }
  }
  private walletHtml() {
    const s = this.snapshot!, w = s.wallet;
    if (!w) return '<p class="empty">Connect your wallet to see balances and manage your bid.</p>' + btn('connect', 'Connect app wallet', 'primary full');
    const balances = `<h2>Your wallet</h2><div class="grid"><div class="card"><span class="meta">Native ETH</span><div class="metric">${formatEth(w.eth)} ETH</div></div><div class="card"><span class="meta">${s.strategy === 'rent' ? 'Deposited ETH (ETHx)' : 'MARKEE'}</span><div class="metric">${s.strategy === 'rent' ? `${formatEth(w.ethx)} ETHx` : w.markee === null ? 'Unavailable' : `${formatEth(w.markee, 2)} MARKEE`}</div></div></div>`;
    if (s.strategy === 'sale') return balances + '<p class="note">Payments reward the paying wallet when this board has RevNet enabled. Manage your messages from the leaderboard.</p>';
    const streaming = BigInt(w.flowRate) > 0n;
    const winning = streaming && !!w.backedMarkee && w.backedMarkee.toLowerCase() === s.top?.toLowerCase();
    const status = !streaming ? '<span class="bid-status">No Active Bid</span>' : winning
      ? `<span class="bid-status streaming">Streaming</span>${infoTip('Your message is winning and its bid is streaming to the board.')}`
      : `<span class="bid-status not-winning">Not Winning</span>${infoTip('Your bid is not winning. The connected refund pool streams its payment back to you until your message wins again.')}`;
    const available = this.balanceMode === 'wrap' ? w.eth : w.ethx;
    const rewardHelp = s.revnetEnabled ? 'Your settled payments earn MARKEE tokens that give you part ownership of the Markee Network.' : 'This board does not currently issue MARKEE.';
    return `${balances}<div class="divider"></div><div class="card stack"><div class="stat"><span>Your Bid</span><strong>${roundedBid(BigInt(w.flowRate) * MONTH)} ETHx/mo</strong></div><div class="stat"><span>Status</span><strong>${status}</strong></div><div class="stat"><span>Runway across all wallet ETHx flows ${infoTip('Based on your ETHx balance and the net rate of every ETHx flow in this wallet, not only Markee bids.')}</span><strong>${w.runwaySeconds === null ? 'No net outflow' : `${(Number(w.runwaySeconds) / 86400).toFixed(1)} days`}</strong></div><p class="meta">Snapshot at ${new Date(w.observedAt * 1000).toLocaleTimeString()}. Balances and rates can change.</p><div class="row">${streaming ? btn('stop', 'Stop Bid', 'danger') : ''}${w.backedMarkee && !w.poolConnected ? btn(`connect-refund:${w.backedMarkee}`, 'Connect refund pool', 'accent') : ''}${btn('refresh', 'Refresh balances')}</div></div><div class="divider"></div><h3>Manage ETHx</h3><div class="balance-tabs" role="group" aria-label="ETHx balance action">${btn('balance:wrap', 'Deposit ETH', this.balanceMode === 'wrap' ? 'primary' : '', `aria-pressed="${this.balanceMode === 'wrap'}"`)}${btn('balance:unwrap', 'Withdraw ETHx', this.balanceMode === 'unwrap' ? 'primary' : '', `aria-pressed="${this.balanceMode === 'unwrap'}"`)}</div><form data-form="balance"><p class="meta">${this.balanceMode === 'wrap' ? 'Convert native ETH to ETHx for streaming bids.' : 'Convert available ETHx back to native ETH.'} Available: ${formatEth(available)} ${this.balanceMode === 'wrap' ? 'ETH' : 'ETHx'}.</p>${this.field('amount', 'Amount', '', '', false)}<div class="balance-percentages" aria-label="Percentage of available balance">${[25, 50, 100].map(percent => btn(`balance-percent:${percent}`, `${percent}%`, 'compact')).join('')}</div><button type="submit" class="btn primary">Review ${this.balanceMode === 'wrap' ? 'Deposit' : 'Withdrawal'}</button></form><div class="divider"></div><div class="card stack"><h3>Your Rewards</h3><p class="meta">MARKEE earned from settled payments ${infoTip(rewardHelp)}</p><div class="stat"><span>Rent ready to settle</span><strong>${formatEth(w.pendingSettlement)} ETH</strong></div><div class="stat"><span>Claimable ETHx pool refund ${infoTip('Refundable ETHx from your message’s connected pool while your bid is not winning.')}</span><strong>${formatEth(w.poolClaimable)} ETHx</strong></div><div class="stat"><span>Recoverable board buffer ${infoTip('ETHx deposited as a refundable buffer for your streaming bid.')}</span><strong>${formatEth(w.withdrawableDeposit)} ETHx</strong></div><div class="row">${BigInt(w.pendingSettlement) > 0n ? btn('settle', s.revnetEnabled ? 'Claim MARKEE' : 'Settle rent', 'primary') : ''}${w.backedMarkee && BigInt(w.poolClaimable) > 0n ? btn(`claim-refund:${w.backedMarkee}`, 'Collect ETHx refund') : ''}${BigInt(w.withdrawableDeposit) > 0n ? btn('withdraw-buffer', 'Recover buffer') : ''}</div></div>`;
  }
  private allowedStrategies(): Array<'sale' | 'rent'> {
    if (this.options.placement.kind !== 'platform-community') return ['rent'];
    const supported: Array<'sale' | 'rent'> = this.options.placement.platformId === 'gardens' ? ['rent'] : ['sale', 'rent'];
    const chosen = this.client.options.allowedStrategies;
    return chosen?.length ? supported.filter(strategy => chosen.includes(strategy)) : supported;
  }
  private activationHtml() {
    const c = this.snapshot?.community;
    if (this.options.placement.kind !== 'platform-community' || !c || c.integration.status !== 'not_integrated' || !c.permissions?.canActivate || !this.account) {
      return this.communityHtml();
    }
    const strategies = this.allowedStrategies();
    if (!strategies.length) return '<p class="note">Activation is unavailable for this platform configuration.</p>';
    const selected = strategies.includes(this.selectedStrategy) ? this.selectedStrategy : strategies[0];
    const sale = selected === 'sale';
    const description = sale
      ? 'Payments transfer native ETH on Base. Use a wallet or contract that can receive native ETH transfers.'
      : 'Payments stream ETHx on Base. Use a wallet or contract that can receive an incoming Superfluid ETHx stream.';
    const choices = strategies.length > 1 ? `<div class="activation-strategies" role="group" aria-label="Payment strategy">${strategies.map(strategy => `<button type="button" class="activation-strategy${strategy === selected ? ' selected' : ''}" data-cmd="strategy:${strategy}" aria-pressed="${strategy === selected}"><strong>${strategy === 'sale' ? 'For Sale' : 'For Rent'}</strong><span>${strategy === 'sale' ? 'One-time ETH payments' : 'Continuous ETHx streams'}</span></button>`).join('')}</div>` : `<p class="activation-fixed">${sale ? 'For Sale · one-time ETH payments' : 'For Rent · continuous ETHx streams'}</p>`;
    return `<div class="activation-flow"><div class="eyebrow">Community setup · Base</div><h2>Activate this community’s Markee</h2><p class="muted">Create a board for this community. Choose where its payments will go before signing an authorization.</p><section class="activation-section"><div class="activation-step"><span>1</span><div><h3>Payment model</h3><p>How supporters fund messages on this board.</p></div></div>${choices}</section><section class="activation-section"><div class="activation-step"><span>2</span><div><h3>Base beneficiary</h3><p>Enter the address that will receive community payments on Base.</p></div></div><label for="base-beneficiary">Beneficiary wallet or contract address on Base</label><input id="base-beneficiary" type="text" inputmode="text" autocomplete="off" spellcheck="false" placeholder="0x…" aria-describedby="base-beneficiary-help" required value="${e(this.baseBeneficiary)}"><p class="activation-help" id="base-beneficiary-help">${e(description)} Address format can be checked here; a contract’s ability to receive payments must be confirmed separately.</p></section><div class="activation-actions">${btn('back', 'Back')}${btn('activate', 'Review activation', 'primary', validBaseBeneficiary(this.baseBeneficiary) ? '' : 'disabled')}</div></div>`;
  }
  private communityHtml() {
    const c = this.snapshot?.community;
    if (!c) return '<p class="note">Community information is unavailable.</p>';
    const manageUrl = this.snapshot?.chainId === 8453 ? 'https://www.markee.xyz/account?section=creator'
      : this.snapshot?.chainId === 11155111 ? 'https://2staging.markee.xyz/account?section=creator' : '';
    const heading = (title: string) => `<div class="row between"><h2>${title}</h2>${link(manageUrl, 'Manage on Markee')}</div>`;
    const generic = this.options.placement.kind === 'platform-community';
    if (generic) {
      const status = c.integration.status;
      const strategies = status === 'not_integrated' ? this.allowedStrategies() : [];
      const pending = status === 'pending_admin';
      const owner = c.platform?.boardOwner;
      const canAccept = pending && !!owner && owner.toLowerCase() === this.account?.toLowerCase();
      const pendingAcceptance = canAccept && this.options.placement.kind === 'platform-community' && !!this.account
        ? this.client.pendingPlatformAdmin(this.options.placement, this.account) : null;
      const action = this.adminProcessing ? btn('admin-check', 'Check community action', 'primary')
        : pendingAcceptance ? btn('check-platform-admin', 'Check board ownership acceptance', 'primary')
        : canAccept ? btn('accept-admin', 'Accept board ownership on Base', 'primary')
        : status === 'not_integrated' && !this.account ? btn('connect', 'Connect community wallet', 'primary')
        : status === 'not_integrated' && c.permissions?.canActivate && strategies.length ? btn('begin-activation', 'Set up community Markee', 'primary')
        : '';
      const explanation = status === 'disabled' ? 'This platform is not yet enabled for Markee activation.'
        : pending ? 'The board was created. Its activator must accept board ownership on Base before it becomes active.'
        : status === 'active' ? 'Revenue is paid directly to the Base beneficiary shown below.'
        : 'An authorized project owner can create one Markee board for this community.';
      return `${heading('Community Markee')}<p class="muted">${e(explanation)}</p><div class="card"><div class="stat"><span>Integration</span><strong>${status === 'active' ? 'Active' : pending ? 'Awaiting board owner' : status === 'disabled' ? 'Not enabled' : 'Not activated'}</strong></div>${c.platform?.beneficiary ? `<p class="meta">Base beneficiary<br><strong class="mono">${e(c.platform.beneficiary)}</strong></p>` : ''}<div class="row">${action || '<span class="meta">No action is available for this wallet.</span>'}</div></div>`;
    }
    const choice = '';
    return `${heading('Community treasury')}<p class="muted">This legacy Gardens integration pays the council treasury on its identity chain. To choose a Base beneficiary, use the new platform activation flow when it is enabled.</p><div class="card"><div class="stat"><span>Integration</span><strong>${c.integration.status === 'active' ? 'Active' : 'Not activated'}</strong></div><div class="stat"><span>Available revenue</span><strong>${formatEth(c.revenue.claimableAmount)} ETH</strong></div>${c.permissions?.councilSafe ? `<p class="meta">Council treasury<br><span class="mono">${e(c.permissions.councilSafe)}</span></p>` : ''}${choice}<div class="row">${this.adminProcessing ? btn('admin-check', 'Check community action', 'primary') : !this.account ? btn('connect', 'Connect community wallet', 'primary') : c.integration.status !== 'active' && c.permissions?.canActivate ? btn('activate', 'Activate community Markee', 'primary') : c.permissions?.canClaim && BigInt(c.revenue.claimableAmount) > 0n ? btn('claim', 'Review revenue claim', 'primary') : '<span class="meta">No authorized action is currently available for this wallet.</span>'}</div></div>`;
  }
  private title() {
    const s = this.snapshot;
    if (this.wallets) return 'Connect your wallet';
    if (this.review) return this.review.action.kind === 'edit-message' ? 'Confirm Your Message Change' : this.review.action.kind === 'edit-name' ? 'Confirm Your Display Name Change' : this.review.action.kind === 'create' && BigInt(this.review.transaction.value) === 0n ? 'Review creation' : 'Review payment';
    if (this.authorization) return 'Review authorization';
    if (this.pending && 'phase' in this.pending && this.pending.safeProposal) return 'Waiting for Safe execution';
    if ((this.pending && !this.inlineWalletRecovery()) || this.preparingStream) return 'Payment in progress';
    if (this.tab === 'wallet') return s?.strategy === 'rent' ? 'Deposit manager' : 'Wallet & rewards';
    if (this.tab === 'activation' && this.options.placement.kind === 'platform-community') return 'Activate community Markee';
    if (this.tab === 'community' || s && (!s.board || s.community?.integration.status === 'pending_admin')) return this.options.placement.kind === 'platform-community' ? 'Community Markee' : 'Community treasury';
    if (this.form?.kind === 'edit') return 'Edit Your Message';
    if (!this.form) return 'Change the Markee Sign';
    if (this.form.entry.owner.toLowerCase() !== this.account?.toLowerCase()) return s?.strategy === 'rent' ? 'Add to This Bid' : 'Fund This Message';
    return s?.strategy === 'sale' ? 'Fund Your Message' : BigInt(s?.wallet?.flowRate ?? '0') > 0n ? 'Manage Your Bid' : 'Start Your Bid';
  }
  private hostedEligible() {
    const s = this.snapshot;
    return !!s && s.strategy === 'sale' && s.chainId === 8453 && s.placement.kind === 'board' && s.revnetEnabled && !!s.token;
  }
  private footerHtml() {
    const s = this.snapshot;
    let actions = '';
    let alignPaymentActions = false;
    if (this.pendingMessage) actions = '';
    else if (this.preparingStream) actions = btn('send', 'Preparing…', 'primary', 'disabled');
    else if (this.wallets) actions = btn('back', 'Back');
    else if (this.review) actions = btn('back', 'Back') + btn('send', this.review.action.kind === 'create-stream' ? this.streamSteps(this.review).label : this.review.action.kind === 'fund' || this.review.action.kind === 'stream' || this.review.action.kind === 'create' && BigInt(this.review.transaction.value) > 0n ? 'Confirm payment' : 'Confirm in wallet', 'primary');
    else if (this.authorization) actions = btn('back', 'Back') + btn('sign', 'Sign authorization', 'primary');
    else if (this.pending && 'phase' in this.pending && this.pending.safeProposal) {
      actions = this.restartingSafe === this.pending.preparation.id
        ? btn('keep-waiting', 'Keep waiting') + btn('confirm-start-over', 'Start over', 'primary')
        : btn('start-over', 'Start over', 'text-button');
    }
    else if (this.pending) actions = btn('check', '<svg class="refresh-icon" aria-hidden="true" focusable="false" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8M21 3v5h-5M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16M8 16H3v5"/></svg>Refresh', 'primary refresh-action');
    else if (s && this.tab === 'main' && s.board && s.community?.integration.status !== 'pending_admin') {
      const editing = this.form?.kind === 'edit';
      const secondary = editing ? btn('back', 'Cancel') : s.strategy === 'rent' && BigInt(s.wallet?.flowRate ?? '0') > 0n ? btn('stop', 'Stop streaming', 'danger') : '';
      if (!this.account) actions = this.hostedEligible()
        ? btn('card', 'Review Payment', 'primary', !this.checkoutChecked || !this.cardAvailable ? 'disabled' : '')
        : btn('connect-review', 'Review Payment', 'primary', 'title="Connect a wallet to continue"');
      else {
        alignPaymentActions = this.cardAvailable && this.hostedEligible() && !editing;
        actions = (alignPaymentActions ? btn('card', 'Pay by card', 'primary') : '') + secondary + `<span class="review-action"><button class="btn primary" type="submit" form="markee-action">${editing ? 'Review Message Change' : 'Review Payment'}</button><span id="balance-tooltip" class="balance-tooltip" role="tooltip" hidden>You don’t have enough ETH for this payment.</span></span>`;
      }
    } else if (s && s.board && s.community?.integration.status !== 'pending_admin') actions = btn('tab:main', 'Back to Message');
    const appUrl = s?.board && [8453, 11155111].includes(s.chainId) ? `https://${s.chainId === 8453 ? 'www' : '2staging'}.markee.xyz/markee/${s.board}` : '';
    const paymentFooter = this.review || this.preparingStream || this.pending?.preparation.action.kind === 'create-stream';
    return `<footer${paymentFooter ? ' class="review-footer"' : alignPaymentActions ? ' class="payment-choice-footer"' : ''}>${paymentFooter ? '' : `<div class="footer-meta"><span>Powered by Markee${appUrl ? ` · ${link(appUrl, 'View in App')}` : ''}</span>${this.account && s?.community && s.board && this.tab !== 'community' && !this.authorization && !this.pending ? btn('tab:community', 'Community accumulated revenue', 'text-button') : ''}</div>`}<div class="footer-actions">${actions}</div></footer>`;
  }
  private safeExecutionHtml(safe: Address, hash = '') {
    const queueUrl = `https://app.safe.global/transactions/queue?safe=base:${safe}`;
    if (this.restartingSafe && this.pending?.preparation.id === this.restartingSafe) {
      return `<section class="safe-execution">
        <p>Markee will stop tracking this proposal. It can still execute in Safe. Check the Safe queue before submitting another payment.</p>
        <div>${link(queueUrl, 'Open Safe queue')}</div>
      </section>`;
    }
    return `<section class="safe-execution">
      <div>${link(queueUrl, 'Open Safe queue')}</div>
      ${this.walletRecoveryForm(hash)}
    </section>`;
  }
  private inlineWalletRecovery() {
    const pending = this.pending;
    return !!pending && 'phase' in pending && !pending.safeProposal && pending.step === undefined
      && (pending.phase === 'submitting' || pending.phase === 'receipt-submitted');
  }
  private walletRecoveryHtml(hash: string) {
    return `<section class="note">
      <p class="meta">Check your wallet before trying again.</p>
      ${this.walletRecoveryForm(hash)}
    </section>`;
  }
  private walletRecoveryForm(hash: string) {
    const expanded = !!this.pending && this.expandedWalletRecovery === this.pending.preparation.id;
    return `${btn('wallet-recovery', 'Verify a transaction hash', 'text-button', `aria-expanded="${expanded}"`)}
      ${expanded ? `<form class="safe-execution-form" data-form="wallet-recovery">
        ${this.error ? `<div class="error" role="alert">${e(this.error)}</div>` : ''}
        <label for="wallet-execution-hash">Transaction hash</label>
        <div class="safe-execution-fields">
          <input id="wallet-execution-hash" name="recovery-hash" value="${e(hash)}" placeholder="0x…" autocomplete="off" spellcheck="false" required />
          <button type="submit" class="btn primary">Verify</button>
        </div>
      </form>` : ''}`;
  }
  private render() {
    if (this.closed) return;
    const active = this.root.activeElement as HTMLElement | null;
    const focusCommand = active?.dataset.cmd;
    const focusId = active?.id;
    const viewKey = this.wallets ? 'wallets' : this.review ? `review:${this.review.id}` : this.authorization ? `authorization:${this.authorization.value.nonce}` : this.pending ? `pending:${'hash' in this.pending ? this.pending.hash : this.pending.phase === 'batch-submitted' ? this.pending.batchId : this.pending.preparation.id}` : `${this.tab}:${this.form?.kind ?? 'create'}:${this.form?.entry.address ?? ''}`;
    const scrollTop = viewKey === this.renderedView ? this.root.querySelector('.content')?.scrollTop ?? 0 : 0;
    this.renderedView = viewKey;
    const shouldFocus = !document.activeElement || document.activeElement === document.body || document.activeElement === this.host;
    const s = this.snapshot;
    const inlineRecovery = this.inlineWalletRecovery();
    const safePending = this.pending && 'phase' in this.pending && this.pending.safeProposal ? this.pending : undefined;
    const recoveryHash = this.root.querySelector<HTMLInputElement>('#wallet-execution-hash')?.value ?? '';
    let body = '';
    if (this.pendingMessage) body = this.messageWarningHtml();
    else if (this.wallets) body = `<h2>Choose your wallet</h2><div class="wallets">${this.wallets.map((w, i) => btn(`wallet:${i}`, e(w.name))).join('')}</div>`;
    else if (this.review) body = this.reviewHtml();
    else if (this.authorization) body = this.authorizationHtml();
    else if (this.preparingStream) body = '<h2>Streaming approval confirmed</h2><p>Preparing the transaction to create your Markee and start streaming.</p>';
    else if (!s) body = this.error ? btn('refresh', 'Retry', 'primary') : '<div class="loading" role="status" aria-live="polite"><span class="spinner"></span>Loading Markee…</div>';
    else if (safePending) body = this.safeExecutionHtml(safePending.preparation.transaction.from, recoveryHash);
    else if (this.pending && this.pending.step !== undefined) body = `<h2>Waiting for streaming approval</h2><p>After it confirms, return here to review and confirm creation of your Markee and stream.</p>${'hash' in this.pending ? `<p class="meta mono">${e(this.pending.hash)}</p>` : `<input name="recovery-hash" aria-label="Approval transaction hash" placeholder="0x…" />${btn('recover', 'Verify approval', 'primary')}`}`;
    else if (this.pending && !inlineRecovery) body = 'phase' in this.pending && this.pending.phase === 'batch-submitted'
        ? `<h2>Waiting for wallet batch</h2><p>The batch was submitted to your wallet. A Safe may need other signers before it executes.</p><p class="meta mono">${e(this.pending.batchId)}</p><p class="note">Do not send a second payment while this batch is pending.</p>`
        : `<h2>Waiting for confirmation</h2><p>Your transaction was sent. You can close this modal and come back to check it.</p><p class="meta mono">${'hash' in this.pending ? e(this.pending.hash) : ''}</p><p class="note">Do not send a second payment while this transaction is pending.</p>`;
    else if (this.tab === 'activation' && this.options.placement.kind === 'platform-community') body = this.activationHtml();
    else if (!s.board || s.community?.integration.status === 'pending_admin' || this.tab === 'community') body = this.communityHtml();
    else if (this.tab === 'wallet') body = this.walletHtml();
    else body = `${this.form?.kind === 'edit' ? '' : this.entriesHtml()}${this.formHtml()}${!this.account && this.hostedEligible() ? `<p class="note">${!this.checkoutChecked ? 'Checking Markee checkout availability…' : !this.cardAvailable ? 'Pay in Markee is temporarily unavailable. Please try again later.' : 'Sign in and pay on Markee. Your payment wallet and rewards are managed there.'}</p>` : ''}`;
    if (inlineRecovery && s) {
      body = this.walletRecoveryHtml(recoveryHash) + body;
    }
    const result = this.result ? `<div class="${this.result.status === 'reverted' || this.result.settlement === 'deferred' ? 'error' : 'success'}">${this.result.status === 'reverted' ? 'Transaction reverted. No action was completed.' : this.result.settlement === 'deferred' ? 'The transaction confirmed, but reward settlement was deferred. Your claim remains available.' : `Transaction confirmed.${this.result.tokensReceived && BigInt(this.result.tokensReceived) > 0n ? ` ${formatEth(this.result.tokensReceived, 2)} MARKEE delivered to your wallet.` : ''}`} ${link(this.result.explorerUrl, 'View receipt')}</div>` : '';
    const streamPayment = this.preparingStream || this.review?.action.kind === 'create-stream'
      || (!inlineRecovery && !safePending && this.pending?.preparation.action.kind === 'create-stream');
    // Keep the original review height through confirmation and the next review.
    // Restored payments have no previous review to measure.
    if (!streamPayment) this.streamPanelHeight = undefined;
    else if (!this.review) this.streamPanelHeight ??= 640;
    const streamHeight = this.streamPanelHeight ? ` style="height:${this.streamPanelHeight}px"` : '';
    this.root.innerHTML = `<style>${styles}</style><div class="overlay"><section class="panel${streamPayment ? ' stream-payment' : ''}"${streamHeight} role="dialog" aria-modal="true" aria-labelledby="markee-title"><header><div class="grow"><h1 id="markee-title">${e(this.title())}</h1></div><button class="close" data-cmd="close" aria-label="Close Markee">×</button></header><main class="content" aria-busy="${this.busy || this.preparingStream || (!s && !this.error)}"><div role="status" aria-live="polite">${this.preparingStream ? '<p class="meta"><span class="spinner"></span>Refreshing payment details…</p>' : this.busy ? `<p class="meta"><span class="spinner"></span>${e(this.busyMessage)}</p>` : ''}${this.error && !((inlineRecovery || safePending) && s) ? `<div class="error">${e(this.error)}</div>` : ''}${result}</div>${s?.warnings.map(w => `<div class="note">${e(w)}</div>`).join('') || ''}${body}</main>${this.footerHtml()}</section></div>`;
    if (streamPayment && this.streamPanelHeight === undefined) {
      this.streamPanelHeight = this.root.querySelector('.panel')?.getBoundingClientRect().height || undefined;
    }
    if (this.busy) this.root.querySelectorAll<HTMLButtonElement>('button:not([data-cmd="close"])').forEach(b => { b.disabled = true; });
    const draft = this.drafts.get(this.draftKey());
    if (draft) for (const field of this.root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('input,textarea,select')) {
      if (draft[field.name] !== undefined) field.value = draft[field.name];
    }
    this.updateFields();
    const content = this.root.querySelector('.content');
    if (content) content.scrollTop = scrollTop;
    this.viewObserver?.disconnect();
    const winner = this.root.querySelector('.winner');
    const top = s?.entries.find(entry => entry.address.toLowerCase() === s.top?.toLowerCase());
    const impressionKey = top ? `${top.address}:${top.message}` : '';
    if (winner && top?.moderated === false && !this.viewed.has(impressionKey) && typeof IntersectionObserver !== 'undefined') {
      this.viewObserver = new IntersectionObserver(entries => {
        if (entries.some(entry => entry.isIntersecting)) {
          this.viewObserver?.disconnect(); this.viewed.add(impressionKey);
          void this.client.recordView(top.address, top.message, window.location.origin).catch(() => { this.viewed.delete(impressionKey); });
        }
      }, { threshold: 0.5 });
      this.viewObserver.observe(winner);
    }
    if (shouldFocus) {
      const target = focusId ? this.root.getElementById(focusId) : focusCommand ? [...this.root.querySelectorAll<HTMLElement>('[data-cmd]')].find(node => node.dataset.cmd === focusCommand) : null;
      (target ?? this.root.querySelector<HTMLElement>('[data-cmd="close"]'))?.focus({ preventScroll: true });
    }
  }

}

export function createMarkee(options: SDKOptions = {}) {
  const client = new MarkeeClient(options);
  let modal: MarkeeModal | undefined;
  let theme = options.theme;
  return {
    client,
    open(options: ModalOptions) { const placement = resolvePlacementInput(options); modal?.close(); modal = new MarkeeModal(client, { ...options, placement, theme: options.theme ?? theme }); return modal; },
    setTheme(next?: MarkeeTheme) { theme = next ?? {}; modal?.setTheme(theme); },
    close() { modal?.close(); modal = undefined; },
  };
}
