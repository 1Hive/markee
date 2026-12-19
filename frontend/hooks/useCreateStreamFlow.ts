'use client'

// Shared purchase flow for activation and message creation. New boards create the Markee and
// stream atomically after the required approvals; older boards retain their resumable sequence.
// The atomic path cannot connect the backer to the new Markee's refund pool (the pool does not exist
// before the transaction), so it relies on createMarkee's autoconnect and, when Superfluid skips it,
// adds a Connect Refunds step that prompts the wallet right after the purchase confirms.

import { useState, useEffect, useRef } from 'react'
import { useAccount, usePublicClient } from 'wagmi'
import { useApproveAndCall } from '@/hooks/useApproveAndCall'
import { useTrackedReceipt } from '@/hooks/useTrackedReceipt'
import { recordSubmitted, waitForStep } from '@/lib/tx/stepReceipt'
import { isOnChainTransaction, isSafeAccount } from '@/lib/tx/onChain'
import { isPendingTxTracked } from '@/lib/tx/pendingStore'
import {
  BATCH_PROPOSED_NOTICE, approveCall, isDefinitelyNotSubmitted, needsApproval, type ApproveAndCallMode, type ContractCall,
} from '@/lib/tx/approveAndCall'
import {
  SAFE_PROPOSAL_QUEUED_MESSAGE, SAFE_PROPOSED_NOTICE, browserSafeProposalStore, checkSafeProposal, clearSafeProposal,
  isRabbyWallet, safeMultiSendRequest, writeSafeProposal,
} from '@/lib/tx/safeMultiSend'
import { decodeEventLog, erc20Abi, parseAbi, type Address, type Hex } from 'viem'
import { CANONICAL_CHAIN } from '@/lib/contracts/addresses'
import { StreamingLeaderboardABI } from '@/lib/contracts/abis'
import {
  STREAMING_BASE, SUPERFLUID_HOST_ABI, CFA_AGREEMENT_ID, GDA_AGREEMENT_ID,
  CFA_FORWARDER_ABI, CFA_FLOW_OPERATOR_ABI, createStreamPermissionCall, buildCreateStreamAuthorizationOps, buildOpenStreamOps, supportsCreateAndStreamBatch,
} from '@/lib/superfluid/streaming'
import { formatTransactionError, formatReceiptError, isUserRejectedError, logTransactionError } from '@/lib/transactionErrors'
import { GDA_FORWARDER, GDA_FORWARDER_ABI, REFUND_PROPOSED_NOTICE, autoconnectWillFail, refundPoolStatus, type RefundPoolStatus } from '@/lib/superfluid/refundPool'
import { classifyPriorStream, clearCreated, loadCreated, planCreateStep, saveCreated, type CreatedMarkee } from '@/lib/superfluid/createResume'
import { textLimitError } from '@/lib/leaderboard/textBytes'

const ETHX = STREAMING_BASE.ethx as Address
const HOST = STREAMING_BASE.host as Address
const CFA_FORWARDER = STREAMING_BASE.cfaForwarder as Address
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000'
const SAFE_THRESHOLD_ABI = parseAbi(['function getThreshold() view returns (uint256)'])

// createMarkee sets up the pool in the same tx, but the RPC node may not reflect
// it immediately after confirmation. Poll until non-zero before proceeding (up to ~18s).
async function waitForPool(
  readFn: (markeeAddress: Address) => Promise<unknown>,
  markeeAddress: Address,
): Promise<Address> {
  for (let i = 0; i < 12; i++) {
    if (i > 0) await new Promise<void>(r => setTimeout(r, 1500))
    const pool = await readFn(markeeAddress) as Address
    if (pool && pool.toLowerCase() !== ZERO_ADDRESS) return pool
  }
  throw new Error('Pool not ready after 18 s — please try again.')
}

const MARKEE_CREATED_ABI = [
  {
    type: 'event', name: 'MarkeeCreated',
    inputs: [
      { name: 'markeeAddress', type: 'address', indexed: true },
      { name: 'owner', type: 'address', indexed: true },
      { name: 'message', type: 'string', indexed: false },
      { name: 'name', type: 'string', indexed: false },
    ],
  },
] as const

export type CreateStreamPhase = 'idle' | 'creating' | 'authorizing' | 'approving' | 'streaming' | 'done'
export type RefundConnectState = 'none' | 'checking' | 'needed' | 'connecting' | 'connected' | 'proposed' | 'skipped' | 'unknown'
const REFUND_SETTLED: RefundConnectState[] = ['connected', 'proposed', 'skipped', 'unknown']
export const REFUND_AFTER_PROPOSAL = 'Once it executes, connect refunds from your account page so they reach your wallet.'
const REFUND_STATUS_ATTEMPTS = 4

// backerMarkee can lag the confirmation on the RPC node, so "backs nothing" is retried a few times.
async function confirmedRefundStatus(read: () => Promise<RefundPoolStatus | null>): Promise<RefundPoolStatus | null | undefined> {
  let known = false
  for (let i = 0; i < REFUND_STATUS_ATTEMPTS; i++) {
    if (i > 0) await new Promise<void>(r => setTimeout(r, 1500))
    try {
      const status = await read()
      known = true
      if (status) return status
    } catch { /* retried below */ }
  }
  return known ? null : undefined
}

export type CreateStreamCalc = { monthlyWei: bigint; ratePerSec: bigint; buffer: bigint; prefund: bigint; value: bigint }

export function useCreateStreamFlow(board: Address, isOpen: boolean) {
  const { address, connector } = useAccount()
  const publicClient = usePublicClient({ chainId: CANONICAL_CHAIN.id })

  const [phase, setPhase] = useState<CreateStreamPhase>('idle')
  // Which path approveAndCall took, so the modal only lists the steps the wallet will ask for.
  const [mode, setMode] = useState<ApproveAndCallMode | null>(null)
  // The new entry point creates the Markee and stream in a single call; approvals may be separate.
  const [combined, setCombined] = useState(false)
  const [permissionStep, setPermissionStep] = useState(false)
  // Waiting on Rabby to turn the one-transaction purchase into a Safe proposal.
  const [proposingToSafe, setProposingToSafe] = useState(false)
  // A Rabby Safe is reviewing a MultiSend batch, whose Rabby preview shows a misleading failure.
  const [multiSendPreview, setMultiSendPreview] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [txHash, setTxHash] = useState<Hex | undefined>(undefined)
  const [refundStep, setRefundStep] = useState(false)
  const [refund, setRefund] = useState<RefundConnectState>('none')
  const refundRef = useRef(refund)
  refundRef.current = refund
  const [refundError, setRefundError] = useState<string | null>(null)
  const [refundPool, setRefundPool] = useState<Address | null>(null)
  const [connectHash, setConnectHash] = useState<Hex | undefined>(undefined)

  const { approveAndCall, batchWithApproval, previewMode, writeContractAsync, isPending, reset } = useApproveAndCall()
  const { isLoading: isConfirming, isSuccess, isError: txReverted, error: receiptError } =
    useTrackedReceipt({ marksListings: true, hash: txHash, chainId: CANONICAL_CHAIN.id })
  const { isSuccess: connectConfirmed, isError: connectReverted, error: connectReceiptError } =
    useTrackedReceipt({ hash: connectHash, chainId: CANONICAL_CHAIN.id })

  const mountedRef = useRef(isOpen)
  mountedRef.current = isOpen

  // createMarkee clones unconditionally -- there is no per-owner uniqueness check on-chain. So if tx 1
  // lands and a later step fails, retrying must resume from the markee that already exists rather than
  // minting a second orphan one. Cleared with the rest of the state when the modal closes.
  const createdRef = useRef<CreatedMarkee | null>(null)

  // Bumped by each purchase attempt and by closing the modal. A wallet request that settles after
  // the modal was closed and reopened (e.g. a pending Rabby Safe proposal) then cannot write its
  // result, or clear the Rabby note, on the attempt that replaced it.
  const attemptRef = useRef(0)

  useEffect(() => {
    if (isSuccess && address) clearCreated(board, address)
  }, [isSuccess, address, board])

  useEffect(() => {
    if (!isOpen) {
      attemptRef.current++
      setPhase('idle'); setMode(null); setCombined(false); setPermissionStep(false); setProposingToSafe(false); setMultiSendPreview(false)
      setError(null); setNotice(null); setTxHash(undefined); createdRef.current = null; reset()
      setRefundStep(false); setRefund('none'); setRefundError(null); setRefundPool(null); setConnectHash(undefined)
    }
  }, [isOpen, reset])

  useEffect(() => {
    if (txReverted && txHash && isOpen) {
      setPhase('idle')
      setError(formatReceiptError(receiptError, 'useCreateStreamFlow.receipt'))
    }
  }, [txReverted, txHash, isOpen, receiptError])

  // The buyer may skip while the wallet prompt is still open; its late answer must not undo that.
  const keepSkipped = (next: RefundConnectState) => (prev: RefundConnectState) => prev === 'skipped' ? prev : next

  async function connectRefunds(pool: Address | null = refundPool) {
    if (!pool || !publicClient || !address || refundRef.current === 'skipped') return
    const attempt = attemptRef.current
    const isCurrent = () => mountedRef.current && attemptRef.current === attempt
    setRefund(keepSkipped('connecting'))
    setRefundError(null)
    try {
      const hash = await writeContractAsync({
        address: GDA_FORWARDER, abi: GDA_FORWARDER_ABI, functionName: 'connectPool', args: [pool, '0x'], chainId: CANONICAL_CHAIN.id,
      }) as Hex
      // Only a Safe can hand back a proposal hash that never reaches the chain.
      const tracked = !await isSafeAccount(publicClient, address) || await isOnChainTransaction(publicClient, hash)
      if (!isCurrent()) return
      if (tracked) setConnectHash(hash)
      else setRefund(keepSkipped('proposed'))
    } catch (e) {
      if (!isCurrent()) return
      setRefund(keepSkipped('needed'))
      if (isUserRejectedError(e)) {
        setRefundError('Refunds are not connected yet.')
      } else {
        logTransactionError(e, 'useCreateStreamFlow.connectPool')
        setRefundError(formatTransactionError(e))
      }
    }
  }

  // Once the purchase confirms: connected (autoconnect worked, or the stream batch connected) ends the
  // flow; otherwise the wallet is asked to connect straight away.
  useEffect(() => {
    if (!isSuccess || !isOpen || refund !== 'none') return
    if (!address || !publicClient) { setRefund('unknown'); return }
    const attempt = attemptRef.current
    const account = address
    setRefund('checking')
    void confirmedRefundStatus(() => refundPoolStatus(publicClient, board, account)).then(status => {
      if (!mountedRef.current || attemptRef.current !== attempt || refundRef.current === 'skipped') return
      if (!status) { setRefund('unknown'); return }
      if (status.connected) { setRefund('connected'); return }
      setRefundPool(status.pool)
      setRefundStep(true)
      void connectRefunds(status.pool)
    })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSuccess, isOpen, address, publicClient, board, refund])

  useEffect(() => {
    if (connectConfirmed) setRefund('connected')
  }, [connectConfirmed])

  useEffect(() => {
    if (!connectReverted || !connectHash) return
    setRefund(keepSkipped('needed'))
    setRefundError(formatReceiptError(connectReceiptError, 'useCreateStreamFlow.connectReceipt'))
    setConnectHash(undefined)
  }, [connectReverted, connectHash, connectReceiptError])

  // A Safe connected through Rabby. Only Rabby honours the Safe `operation` field (safeMultiSend.ts).
  async function isSafeViaRabby(account: Address): Promise<boolean> {
    if (!publicClient || !connector) return false
    const provider = await connector.getProvider().catch(() => null)
    if (!isRabbyWallet(connector.id, provider)) return false
    const code = await publicClient.getCode({ address: account }).catch(() => undefined)
    if (!code || code === '0x') return false
    return publicClient.readContract({ address: account, abi: SAFE_THRESHOLD_ABI, functionName: 'getThreshold' })
      .then(threshold => threshold > 0n, () => false)
  }

  async function activate(
    message: string,
    calc: CreateStreamCalc,
    opts: { maxLen: number; maxNameLen: number; belowMin: boolean; minMonthlyEth: string },
    name = '',
  ) {
    const attempt = ++attemptRef.current
    // False once the modal closes or a newer attempt starts: a late result must not land on it.
    const isCurrent = () => mountedRef.current && attemptRef.current === attempt
    setError(null)
    setNotice(null)
    setMode(null)
    setCombined(false)
    setPermissionStep(false)
    setProposingToSafe(false)
    setMultiSendPreview(false)
    setRefundStep(false)
    if (!address || !publicClient) return
    if (!message.trim()) { setError('Enter a message.'); return }
    const textError = textLimitError('Message', message, opts.maxLen) ?? textLimitError('Name', name, opts.maxNameLen)
    if (textError) { setError(textError); return }
    if (calc.ratePerSec <= 0n) { setError('Enter a monthly rate.'); return }
    if (opts.belowMin) { setError(`The minimum on this board is ${opts.minMonthlyEth} ETH / month.`); return }
    if (calc.prefund <= calc.buffer) { setError('Not enough ETH in your wallet to start this stream. Add funds, then try again.'); return }

    try {
      // Guard: the board's onFlowCreated callback calls createFlow to the beneficiary internally,
      // which reverts if the backer already has a stream to the board. Stop it first.
      const existingRate = await publicClient.readContract({
        address: CFA_FORWARDER, abi: CFA_FORWARDER_ABI,
        functionName: 'getFlowrate', args: [ETHX, address, board],
      }) as bigint
      if (existingRate > 0n) {
        clearSafeProposal(browserSafeProposalStore, CANONICAL_CHAIN.id, address, board)
        setError('You already have an active stream to this board. Stop it first from your account page, then activate your new Markee.')
        return
      }

      // A purchase proposed to this Safe earlier cannot be tracked (see safeMultiSend.ts): warn once.
      if (checkSafeProposal(browserSafeProposalStore, CANONICAL_CHAIN.id, address, board) === 'warn') {
        setError(SAFE_PROPOSAL_QUEUED_MESSAGE)
        return
      }

      // ── Tx 1: Create Markee (skipped when resuming a partly-finished attempt) ──
      const owner = address.toLowerCase()
      if (createdRef.current?.owner !== owner) createdRef.current = loadCreated(board, owner)
      // A saved markee whose stream was already submitted (e.g. the modal closed before it confirmed,
      // so the isSuccess effect never cleared it) must be resolved before it is reused or edited.
      if (createdRef.current?.streamHash) {
        const priorHash = createdRef.current.streamHash
        let receipt: 'success' | 'reverted' | null = null
        try {
          receipt = (await publicClient.getTransactionReceipt({ hash: priorHash })).status
        } catch (e) {
          // Only "no receipt yet" means no receipt. Any other RPC failure leaves the answer unknown,
          // and guessing could edit a markee that is already backed.
          if ((e as { name?: string })?.name !== 'TransactionReceiptNotFoundError') {
            setError('Could not check your previous stream on this board. Check your connection and try again.')
            return
          }
        }
        const prior = classifyPriorStream(receipt, isPendingTxTracked(priorHash))
        if (prior === 'in-flight') {
          setError('Your previous stream on this board is still confirming. Wait for it to finish, or if Basescan shows it never went through, dismiss it and try again.')
          return
        }
        if (prior === 'reusable') {
          const { streamHash: _reverted, ...unbacked } = createdRef.current
          createdRef.current = unbacked
          saveCreated(board, unbacked)
        } else {
          clearCreated(board, owner)
          createdRef.current = null
        }
      }
      const stepCtx = { account: address, board, label: 'Your stream', chainId: CANONICAL_CHAIN.id }

      // ── Atomic createMarkeeAndStream on upgraded boards ──
      // A fresh purchase only: a saved, partly-finished attempt already has its Markee and resumes below.
      // A wallet that cannot batch approves first, then calls the same function below.
      if (!createdRef.current) {
        const version = await publicClient.readContract({ address: board, abi: StreamingLeaderboardABI, functionName: 'VERSION' })
          .catch(() => undefined) as string | undefined
        if (supportsCreateAndStreamBatch(version)) {
          const [operator, heldDeposit, connectWillBeNeeded] = await Promise.all([
            publicClient.readContract({ address: CFA_FORWARDER, abi: CFA_FLOW_OPERATOR_ABI, functionName: 'getFlowOperatorPermissions', args: [ETHX, address, board] }),
            publicClient.readContract({ address: board, abi: StreamingLeaderboardABI, functionName: 'backerDeposit', args: [address] }),
            autoconnectWillFail(publicClient, address),
          ])
          const proposedNotice = (base: string) => connectWillBeNeeded ? `${base} ${REFUND_AFTER_PROPOSAL}` : base
          const depositTopUp = calc.buffer > heldDeposit ? calc.buffer - heldDeposit : 0n
          const permission = createStreamPermissionCall(ETHX, board, calc.ratePerSec, operator[0], operator[1], CANONICAL_CHAIN.id)
          if (!isCurrent()) return
          setRefundStep(connectWillBeNeeded === true)
          const streamCall: ContractCall = {
            address: board, abi: StreamingLeaderboardABI, functionName: 'createMarkeeAndStream',
            args: [message, name, calc.ratePerSec], value: calc.value, chainId: CANONICAL_CHAIN.id,
          }
          const batch = await batchWithApproval(
            { account: address, token: ETHX, spender: board, amount: depositTopUp, before: permission ? [permission] : [], call: streamCall },
            { onMode: m => { setMode(m); setCombined(true); setPhase('streaming') } },
          )
          if (batch.kind === 'proposed') {
            if (!isCurrent()) return
            setPhase('idle')
            setNotice(proposedNotice(BATCH_PROPOSED_NOTICE))
            return
          }
          if (batch.kind === 'submitted') {
            recordSubmitted(batch.hash, stepCtx)
            if (!isCurrent()) return
            setTxHash(batch.hash)
            return
          }
          if (!isCurrent()) return
          setMode(null)
          setCombined(false)

          // Rabby proposes the board call directly when authorized, or batches the required approvals first.
          const safeConnector = connector
          if (safeConnector && await isSafeViaRabby(address)) {
            const allowance = await publicClient.readContract({ address: ETHX, abi: erc20Abi, functionName: 'allowance', args: [address, board] })
            const calls = [
              ...(permission ? [permission] : []),
              ...(needsApproval(allowance, depositTopUp) ? [approveCall(ETHX, board, depositTopUp, CANONICAL_CHAIN.id)] : []),
              streamCall,
            ]
            if (!isCurrent()) return
            setMode('batch')
            setCombined(true)
            setPhase('streaming')
            setProposingToSafe(true)
            setMultiSendPreview(calls.length > 1)
            // Written before the prompt; only a definite refusal proves nothing was proposed.
            writeSafeProposal(browserSafeProposalStore, CANONICAL_CHAIN.id, address, board, { at: Date.now(), warned: false })
            let returned: unknown
            try {
              const provider = await safeConnector.getProvider() as { request: (args: { method: string; params: unknown[] }) => Promise<unknown> }
              returned = await provider.request({ method: 'eth_sendTransaction', params: [safeMultiSendRequest(address, calls)] })
              // A threshold-1 Safe may execute at once and return the real transaction hash: track it
              // like any other purchase. Otherwise it is the Safe's own hash for a queued proposal.
              if (typeof returned === 'string' && /^0x[0-9a-fA-F]{64}$/.test(returned)
                && await isOnChainTransaction(publicClient, returned as Hex)) {
                clearSafeProposal(browserSafeProposalStore, CANONICAL_CHAIN.id, address, board)
                recordSubmitted(returned as Hex, stepCtx)
                if (!isCurrent()) return
                setTxHash(returned as Hex)
                return
              }
            } catch (e) {
              if (isDefinitelyNotSubmitted(e)) clearSafeProposal(browserSafeProposalStore, CANONICAL_CHAIN.id, address, board)
              throw e
            } finally {
              if (attemptRef.current === attempt) {
                setProposingToSafe(false)
                setMultiSendPreview(false)
              }
            }
            if (!isCurrent()) return
            setPhase('idle')
            setNotice(proposedNotice(SAFE_PROPOSED_NOTICE))
            return
          }

          // Host batching combines CFA permission and token approval even for a plain EOA.
          // The second transaction creates, wraps, deposits and streams atomically.
          setCombined(true)
          setMode('direct')
          const [allowance, cfaAgreement] = await Promise.all([
            publicClient.readContract({ address: ETHX, abi: erc20Abi, functionName: 'allowance', args: [address, board] }),
            publicClient.readContract({ address: HOST, abi: SUPERFLUID_HOST_ABI, functionName: 'getAgreementClass', args: [CFA_AGREEMENT_ID] }),
          ])
          const approvals = buildCreateStreamAuthorizationOps({ token: ETHX, board, cfaAgreement, rate: calc.ratePerSec,
            permissions: operator[0], flowAllowance: operator[1], approvalAmount: needsApproval(allowance, depositTopUp) ? depositTopUp : 0n })
          if (!isCurrent()) return
          if (approvals.length) {
            setPermissionStep(true)
            setPhase('authorizing')
            const hash = await writeContractAsync({ address: HOST, abi: SUPERFLUID_HOST_ABI, functionName: 'batchCall', args: [approvals], chainId: CANONICAL_CHAIN.id })
            const receipt = await waitForStep(publicClient, hash, { ...stepCtx, label: 'Authorize stream and buffer' })
            if (receipt.status !== 'success') throw new Error('The stream authorization transaction reverted.')
            if (!isCurrent()) return
          }
          setPhase('streaming')
          const hash = await writeContractAsync({ address: board, abi: StreamingLeaderboardABI, functionName: 'createMarkeeAndStream', args: [message, name, calc.ratePerSec], value: calc.value, chainId: CANONICAL_CHAIN.id })
          recordSubmitted(hash, stepCtx)
          if (isCurrent()) setTxHash(hash)
          return
        }
      }

      // List the approval step from the start when the wallet will ask for it, instead of adding it
      // after the Markee is created. approveAndCall reports the path it actually takes later on.
      {
        const heldDeposit = await publicClient.readContract({ address: board, abi: StreamingLeaderboardABI, functionName: 'backerDeposit', args: [address] }) as bigint
        const topUp = calc.buffer > heldDeposit ? calc.buffer - heldDeposit : 0n
        const predicted = await previewMode(address, ETHX, board, topUp, CANONICAL_CHAIN.id).catch(() => null)
        if (!isCurrent()) return
        setMode(predicted)
      }

      const createStep = planCreateStep(createdRef.current, message)
      if (createdRef.current && createStep === 'update') {
        setPhase('creating')
        const editHash = await writeContractAsync({
          address: board,
          abi: StreamingLeaderboardABI,
          functionName: 'updateMessage',
          args: [createdRef.current.markee, message],
          chainId: CANONICAL_CHAIN.id,
        })
        const editReceipt = await waitForStep(publicClient, editHash, stepCtx)
        if (editReceipt.status !== 'success') throw new Error('Updating the message reverted.')
        createdRef.current = { ...createdRef.current, message }
        saveCreated(board, createdRef.current)
        if (!isCurrent()) return
      }
      if (!createdRef.current) {
        setPhase('creating')
        const createHash = await writeContractAsync({
          address: board,
          abi: StreamingLeaderboardABI,
          functionName: 'createMarkee',
          args: [message, name],
          chainId: CANONICAL_CHAIN.id,
        })
        const createReceipt = await waitForStep(publicClient, createHash, stepCtx)
        if (createReceipt.status !== 'success') throw new Error('Create Markee transaction reverted.')

        // Decode markee address from MarkeeCreated event
        let created: Address | null = null
        for (const log of createReceipt.logs) {
          if (log.address.toLowerCase() !== board.toLowerCase()) continue
          try {
            const ev = decodeEventLog({ abi: MARKEE_CREATED_ABI, data: log.data, topics: log.topics })
            if (ev.eventName === 'MarkeeCreated') { created = ev.args.markeeAddress; break }
          } catch { /* not the right event, keep scanning */ }
        }
        if (!created) throw new Error('Could not find new Markee address in receipt.')

        // Pool is created inside createMarkee but the RPC may lag behind chain state.
        const createdPool = await waitForPool(
          (addr) => publicClient.readContract({ address: board, abi: StreamingLeaderboardABI, functionName: 'poolOf', args: [addr] }),
          created,
        )
        createdRef.current = { markee: created, pool: createdPool, owner, message }
        saveCreated(board, createdRef.current)
        if (!isCurrent()) return
      }
      const { markee: markeeAddress, pool } = createdRef.current

      const [cfaAgreement, gdaAgreement, heldDeposit] = await Promise.all([
        publicClient.readContract({ address: HOST, abi: SUPERFLUID_HOST_ABI, functionName: 'getAgreementClass', args: [CFA_AGREEMENT_ID] }),
        publicClient.readContract({ address: HOST, abi: SUPERFLUID_HOST_ABI, functionName: 'getAgreementClass', args: [GDA_AGREEMENT_ID] }),
        publicClient.readContract({ address: board, abi: StreamingLeaderboardABI, functionName: 'backerDeposit', args: [address] }),
      ])
      const depositTopUp = calc.buffer > (heldDeposit as bigint) ? calc.buffer - (heldDeposit as bigint) : 0n
      if (!isCurrent()) return

      // ── Tx 2 + 3: approve (if needed) and open the stream, as one batch when the wallet can ──
      setPhase('streaming')
      const ops = buildOpenStreamOps({
        ethx: ETHX,
        board,
        markee: markeeAddress,
        backer: address,
        ratePerSec: calc.ratePerSec,
        buffer: depositTopUp,
        cfaAgreement: cfaAgreement as Address,
        gdaAgreement: gdaAgreement as Address,
        pool: pool as Address,
        wrapValue: calc.value,
      })
      const result = await approveAndCall(
        {
          account: address, token: ETHX, spender: board, amount: depositTopUp,
          call: {
            address: HOST,
            abi: SUPERFLUID_HOST_ABI,
            functionName: 'batchCall',
            args: [ops],
            value: calc.value,
            chainId: CANONICAL_CHAIN.id,
          },
        },
        {
          step: stepCtx,
          onMode: setMode,
          onApproving: () => setPhase('approving'),
          onApproved: () => setPhase('streaming'),
          isActive: () => isCurrent(),
        },
      )
      if (result.kind === 'aborted') return
      if (result.kind === 'proposed') {
        if (!isCurrent()) return
        setPhase('idle')
        setNotice(BATCH_PROPOSED_NOTICE)
        return
      }
      const streamHash = result.hash
      recordSubmitted(streamHash, stepCtx)
      createdRef.current = { ...createdRef.current, streamHash }
      saveCreated(board, createdRef.current)
      if (!isCurrent()) return
      setTxHash(streamHash)

    } catch (e: unknown) {
      if (!isCurrent()) return
      setPhase('idle')
      logTransactionError(e, 'useCreateStreamFlow')
      setError(formatTransactionError(e))
    }
  }

  return {
    phase, mode, combined, permissionStep, error, setError, notice, txHash, isPending: isPending || proposingToSafe, multiSendPreview, isConfirming, activate,
    purchaseConfirmed: isSuccess,
    isSuccess: isSuccess && REFUND_SETTLED.includes(refund),
    refund: {
      state: refund,
      step: refundStep,
      error: refundError,
      outstanding: isSuccess && !REFUND_SETTLED.includes(refund),
      connect: () => { void connectRefunds() },
      skip: () => setRefund('skipped'),
      proposedNotice: refund === 'proposed' ? REFUND_PROPOSED_NOTICE : null,
    },
  }
}
