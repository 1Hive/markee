export type ModerationSeverity = 'relaxed' | 'standard' | 'strict';
/**
 * Optional automatic moderation rules. Scams & phishing are always checked. Omitted rules
 * follow `severity` (Standard by default): Standard enables profanity only, Strict enables
 * all four, Relaxed none.
 */
export interface ModerationRules {
  /** Profanity dictionaries. */
  profanity?: boolean;
  /** Any link or domain (ENS names are controlled by `ens`). */
  links?: boolean;
  /** Wallet and contract addresses, full or abbreviated (0x1234…abcd). */
  addresses?: boolean;
  /** ENS names such as name.eth. */
  ens?: boolean;
}
/** Versioned policies are forwarded as a whole to Markee. The server validates the version and rules. */
export interface ModerationOptions { version?: number; severity?: ModerationSeverity; rules?: ModerationRules & Record<string, boolean | undefined> }
export interface MessageCheck { enabled: boolean; state: 'pass' | 'soft-flagged' | 'unavailable'; contentHash: string; engine: string; policyVersion: string; reason?: string; reasonCodes?: string[] }
export interface EntryModeration { state: 'visible' | 'manual-flagged' | 'soft-flagged' | 'unavailable'; contentHash: string; reason?: string; reasonCodes?: string[]; policyVersion: string }
export type Address = `0x${string}`;
export type Hex = `0x${string}`;
export type Placement =
  | { kind: 'board'; chainId: number; address: Address }
  | { kind: 'gardens-community'; chainId: number; community: Address }
  /** A Markee-registered platform identity; chainId identifies the platform's identity chain. */
  | { kind: 'platform-community'; platformId: string; chainId: number; communityId: string };
export interface MultiBoard { platformId: string; chainId: number; communityId: string }
/** Existing placements remain supported; multiBoard is the three-field platform shorthand. */
export type PlacementInput = { placement: Placement; multiBoard?: never } | { placement?: never; multiBoard: MultiBoard };
export interface Entry {
  address: Address; owner: Address; message: string; name: string;
  score: string; totalFunds: string; aggregateRate: string; legacyFloor: string;
  moderation?: EntryModeration; moderated: boolean | null; views: number | null;
  /** True when the API withheld `name` (sent as '') because it looked like another wallet's address or ENS name. Show the owner instead. */
  nameWithheld?: boolean;
  /** On a board that requires approval: this Markee's own message is not approved. Missing means approved or not applicable. */
  unapproved?: boolean;
}
export interface WalletState {
  address: Address; eth: string; markee: string | null; ethx: string;
  backedMarkee: Address | null; flowRate: string; deposit: string; withdrawableDeposit: string;
  pendingSettlement: string; refundRate: string; pool: Address | null;
  poolConnected: boolean; poolClaimable: string; netFlowRate: string;
  runwaySeconds: string | null; observedAt: number;
}
export interface CommunityState {
  integration: { status: 'not_integrated' | 'pending_admin' | 'active' | 'disabled'; leaderboardAddress: Address | null; vaultAddress: Address | null };
  markeeChainId: number; revenue: { claimableAmount: string; symbol: string };
  permissions?: { canActivate: boolean; canClaim: boolean; councilSafe: Address | null };
  /** Additive platform metadata. Older clients may ignore it. */
  platform?: { id: string; communityId: string; destinationChainId: number; recipient: Address | null; enabled?: boolean; beneficiary?: Address | null; boardOwner?: Address | null };
}
export interface Snapshot {
  /** Missing means disabled; only upgraded rental boards advertise this. */
  features?: { createAndStream?: boolean };
  autoModerationEnabled?: boolean;
  /** Missing means disabled. When true, the board's moderators approve a message before it is paid for, and unapproved messages stay hidden. */
  requireApproval?: boolean;
  /** On a board that requires approval, present while the first-ranked Markee's own message is not approved: the board's last approved leading message, which the sign shows in its place. */
  lastApproved?: { message: string; name: string };
  freshness?: { updatedAt: number; freshUntil: number; staleUntil: number; stale: boolean; refreshing: boolean };
  apiVersion: 1; placement: Placement; board: Address | null; chainId: number;
  beneficiary?: Address | null;
  strategy: 'sale' | 'rent'; name: string; minimum: string;
  maxMessageBytes: number; maxNameBytes: number; revnetEnabled: boolean;
  token: Address | null; entries: Entry[]; nextOffset: number | null; count: number;
  top: Address | null; rankedTop: Address | null; wallet: WalletState | null;
  community?: CommunityState; warnings: string[]; blockNumber: string;
  metadata?: { siteUrl: string | null; logoUrl: string | null; verifiedUrls: string[] } | null;
}
export type Action =
  | { kind: 'create-stream'; message: string; name: string; monthlyAmount: string }
  | { kind: 'create'; message: string; name: string; amount?: string }
  | { kind: 'fund'; markee: Address; amount: string }
  | { kind: 'edit-message'; markee: Address; message: string }
  | { kind: 'edit-name'; markee: Address; name: string }
  | { kind: 'stream'; markee: Address; monthlyAmount: string }
  | { kind: 'stop' | 'withdraw-buffer' | 'settle' }
  | { kind: 'claim-refund' | 'connect-refund'; markee: Address }
  | { kind: 'wrap' | 'unwrap'; amount: string }
  | { kind: 'claim-top'; markee: Address };
export interface PreparedAction {
  id: string; expiresAt: number; placement: Placement; action: Action;
  transaction: { from: Address; to: Address; chainId: number; data: Hex; value: Hex; gas: Hex };
  /** Required approvals, in order. `submit` batches these when supported; direct wallets send the first prerequisite and must prepare again after it confirms. */
  prerequisites?: PreparedAction['transaction'][];
  review: { moderation?: MessageCheck; title: string; lines: string[]; estimatedGasCost: string; reward: string; estimatedTokens?: string;
    paymentRouting?: { beneficiary?: Address; beneficiaryBps?: number; revnetTerminal?: Address; revnetBps?: number };
    streamDetails?: { effectiveMonthlyWei: string; bufferTopUpWei: string } };
}
export interface TransactionResult {
  status: 'pending' | 'confirmed' | 'reverted'; hash: Hex; explorerUrl: string;
  /** An approval confirmed; prepare the original action again before continuing. Never a payment confirmation. */
  stage?: 'prerequisite';
  createdMarkee?: Address; tokensReceived?: string; settlement?: 'paid' | 'deferred';
}
export interface ClaimQuote {
  bridgeProtocol: 'across' | 'lifi' | 'squid' | 'none'; bridged: boolean;
  claimAmount: string; estimatedFeeAmount: string; estimatedNetworkFeeAmount: string;
  expectedAmountOut: string; destinationSymbol: string; expiresAt: number; markeeChainId: number;
}
export interface Authorization {
  nonce: string; typedData: {
    domain: { name: string; version: string; chainId: number; verifyingContract: Address };
    types: Record<string, { name: string; type: string }[]>;
    primaryType: string; message: Record<string, unknown>;
  };
}
export interface AdminResult {
  transactionHash: Hex; transactionUrl?: string; bridgeName?: string | null;
  bridged?: boolean; bridgeProtocol?: ClaimQuote['bridgeProtocol'];
  expectedAmountOut?: string; destinationSymbol?: string;
}
export interface AdminOperation {
  id: string; status: 'working' | 'submitted' | 'complete' | 'failed';
  result?: AdminResult; error?: string;
}
export interface BridgeStatus {
  status: 'needs_gas' | 'not_found' | 'ongoing' | 'partial_success' | 'refund' | 'success' | 'unknown';
  destinationTransactionUrl: string | null; sourceTransactionUrl: string | null;
}
export interface EIP1193Provider {
  request(args: { method: string; params?: readonly unknown[] | object }): Promise<unknown>;
  on?(event: string, listener: (...args: unknown[]) => void): void;
  removeListener?(event: string, listener: (...args: unknown[]) => void): void;
}
/** Return the app's selected wallet. Never create a second wallet session. */
export interface WalletAdapter {
  getProvider(): Promise<EIP1193Provider | null>;
  connect?(): Promise<EIP1193Provider>;
}
/** Semantic color pairs used by the modal and sign, including forms and notices. */
export interface MarkeeThemeColors {
  background: string; surface: string; text: string; muted: string; border: string;
  inputBackground: string; inputText: string;
  primary: string; primaryText: string; accent: string; accentText: string;
  accentSurface: string; accentSurfaceText: string; accentBorder: string;
  selected: string; selectedText: string;
  info: string; infoText: string; error: string; errorText: string;
  /** Optional warning colors; omitted values use the light/dark defaults. */
  warning?: string; warningText?: string; warningBorder?: string;
  success: string; successText: string; link: string; focusRing: string; overlay: string;
}
export interface MarkeeTheme {
  /** Defaults to light. System follows the OS preference, including live changes. */
  mode?: 'light' | 'dark' | 'system';
  /** Overrides the selected palette. Set foreground/background pairs together. */
  colors?: Partial<MarkeeThemeColors>;
  /** A CSS font-family stack. Fonts are supplied by the host app. */
  fontFamily?: string;
  /** Panel corner radius in pixels, clamped to 0–48. Controls scale with it. Default: 22. */
  radius?: number;
  /** Card corner radius in pixels, 0–48. Defaults to 64% of radius. */
  cardRadius?: number;
  /** Button and input corner radius in pixels, 0–48. Defaults to 45% of radius. */
  controlRadius?: number;
  /** Sign hover surface color. Defaults to the normal surface; set false to keep it unchanged. */
  sign?: {
    hoverBackground?: string | false;
    /** Fade in the Markee logo behind the message on hover. Enabled by default. */
    hoverLogo?: boolean;
  };
}
export interface SDKOptions {
  /** Automatic moderation preset and/or individual rules. Defaults to Standard; manual flags always apply. */
  moderation?: ModerationOptions;
  /** Activation choices shown by this integration. This is a display preference, not an API authorization rule. */
  allowedStrategies?: Array<'sale' | 'rent'>;
  /** Optional development override; defaults to the Markee-hosted API. */
  checkoutWindow?: 'tab' | 'redirect';
  apiUrl?: string; wallet?: WalletAdapter; fetch?: typeof fetch;
  /** Public page/domain to verify for this board; omit to disable automatic registration. */
  siteUrl?: string;
  onSiteVerification?: (result: SiteVerification) => void;
  theme?: MarkeeTheme;
  onEvent?: (event: { type: 'submitted' | 'confirmed' | 'error'; hash?: Hex; message?: string }) => void;
}

export interface SiteVerification { verified: boolean; url: string; verifiedUrls?: string[]; message?: string }

export interface CheckoutSession { checkoutOrigin?: string; id: string; readToken: string; writeToken: string; expiresAt: number }
export interface CheckoutStatus {
  id: string; status: 'created' | 'ready' | 'signing' | 'submitted' | 'confirmed' | 'reverted';
  account?: Address; result?: TransactionResult; expiresAt: number;
}
