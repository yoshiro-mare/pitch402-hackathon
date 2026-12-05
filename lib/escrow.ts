/**
 * Server-side client for the PitchEscrow contract (contracts/src/PitchEscrow.sol).
 *
 * The server is the contract's `operator`: it allocates each settled x402
 * payment to a review (`open`), pays the curator for a valid decision, accept
 * or decline (`decide`, v3), and refunds when no valid decision can be made
 * (`cancel`). `refund` after the deadline is permissionless onchain; the
 * server calls it too so artists do not have to. See docs/REVIEWS.md.
 *
 * Every operator call is sent from one key and therefore shares one nonce, so
 * calls are queued and sent one at a time.
 */
import {
  createPublicClient,
  createWalletClient,
  http,
  publicActions,
  keccak256,
  toHex,
  type Address,
  type Hex,
} from 'viem'
import { nonceManager, privateKeyToAccount } from 'viem/accounts'
import { baseSepolia } from 'viem/chains'
import { ESCROW_ADDRESS, ESCROW_V3_ADDRESS } from '@/config/pitch402.config'

export const ESCROW_ABI = [
  {
    type: 'function',
    name: 'open',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'id', type: 'bytes32' },
      { name: 'artist', type: 'address' },
      { name: 'curator', type: 'address' },
      { name: 'amount', type: 'uint96' },
      { name: 'deadline', type: 'uint40' },
    ],
    outputs: [],
  },
  {
    type: 'function',
    name: 'decide',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'id', type: 'bytes32' },
      { name: 'accepted', type: 'bool' },
      { name: 'feedbackHash', type: 'bytes32' },
    ],
    outputs: [],
  },
  { type: 'function', name: 'cancel', stateMutability: 'nonpayable', inputs: [{ name: 'id', type: 'bytes32' }], outputs: [] },
  { type: 'function', name: 'refund', stateMutability: 'nonpayable', inputs: [{ name: 'id', type: 'bytes32' }], outputs: [] },
  {
    type: 'function',
    name: 'getReview',
    stateMutability: 'view',
    inputs: [{ name: 'id', type: 'bytes32' }],
    outputs: [
      {
        name: '',
        type: 'tuple',
        components: [
          { name: 'artist', type: 'address' },
          { name: 'amount', type: 'uint96' },
          { name: 'curator', type: 'address' },
          { name: 'deadline', type: 'uint40' },
          { name: 'status', type: 'uint8' },
          { name: 'feeBps', type: 'uint16' },
          { name: 'accepted', type: 'bool' },
        ],
      },
    ],
  },
  { type: 'function', name: 'feeBps', stateMutability: 'view', inputs: [], outputs: [{ name: '', type: 'uint16' }] },
  { type: 'function', name: 'unallocated', stateMutability: 'view', inputs: [], outputs: [{ name: '', type: 'uint256' }] },
] as const

/** v3 Status enum: None, Pending, Decided, Refunded. */
export type OnchainStatus = 'none' | 'pending' | 'decided' | 'refunded'
const STATUS: OnchainStatus[] = ['none', 'pending', 'decided', 'refunded']

export class EscrowError extends Error {
  constructor(message: string, public readonly detail: string | null = null) {
    super(message)
    this.name = 'EscrowError'
  }
}

function rpcUrl(): string {
  return process.env.BASE_SEPOLIA_RPC_URL?.trim() || 'https://sepolia.base.org'
}

function operatorKey(): Hex | null {
  const key = process.env.ESCROW_OPERATOR_PRIVATE_KEY?.trim()
  return key && /^0x[0-9a-fA-F]{64}$/.test(key) ? (key as Hex) : null
}

/** Escrow is on when the contract address and the operator key are both configured. */
export function escrowEnabled(): boolean {
  return ESCROW_ADDRESS !== null && operatorKey() !== null
}

/**
 * The server speaks the v3 contract (decide/cancel). If PITCH402_ESCROW_ADDRESS
 * still names an older deployment, a review opened there could never be decided
 * and the artist would wait out the deadline for a refund. Buys refuse instead.
 */
export function escrowVersionMismatch(): string | null {
  if (!escrowEnabled()) return null
  if (ESCROW_ADDRESS!.toLowerCase() === ESCROW_V3_ADDRESS.toLowerCase()) return null
  return `PITCH402_ESCROW_ADDRESS is ${ESCROW_ADDRESS}, not the v3 contract ${ESCROW_V3_ADDRESS}`
}

export function escrowAddress(): Address {
  if (!ESCROW_ADDRESS) throw new EscrowError('PITCH402_ESCROW_ADDRESS is not set')
  return ESCROW_ADDRESS as Address
}

/** The onchain review id for a submission. Deterministic, so a retried `open` fails safely. */
export function escrowId(submissionId: string): Hex {
  return keccak256(toHex(submissionId))
}

type EscrowGlobals = {
  queue?: Promise<unknown>
  account?: ReturnType<typeof privateKeyToAccount>
  reader?: ReturnType<typeof makeReader>
}
const globalForEscrow = globalThis as unknown as { __pitch402Escrow?: EscrowGlobals }
const shared = (globalForEscrow.__pitch402Escrow ??= {})

/**
 * One account object per process, with viem's nonce manager. The operator key
 * also pays gas for x402 settlement when the server is its own facilitator
 * (lib/facilitator.ts), so two senders share its nonce and must share this.
 */
function operatorAccount() {
  const key = operatorKey()
  if (!key) throw new EscrowError('ESCROW_OPERATOR_PRIVATE_KEY is not set')
  return (shared.account ??= privateKeyToAccount(key, { nonceManager }))
}

/** A wallet client for the operator with read actions attached, as the x402 facilitator signer expects. */
export function operatorWalletClient() {
  return createWalletClient({ chain: baseSepolia, transport: http(rpcUrl()), account: operatorAccount() }).extend(
    publicActions,
  )
}

function makeReader() {
  return createPublicClient({ chain: baseSepolia, transport: http(rpcUrl()) })
}

/** A read-only client for chain reads that need no operator key (fees, review lookups). */
export function readClient() {
  return (shared.reader ??= makeReader())
}

export function operatorConfigured(): boolean {
  return operatorKey() !== null
}

function clients() {
  const transport = http(rpcUrl())
  const account = operatorAccount()
  return {
    account,
    publicClient: createPublicClient({ chain: baseSepolia, transport }),
    walletClient: createWalletClient({ chain: baseSepolia, transport, account }),
  }
}

/** Run operator transactions strictly one after another. */
function enqueue<T>(run: () => Promise<T>): Promise<T> {
  const next = (shared.queue ?? Promise.resolve()).then(run, run)
  shared.queue = next.catch(() => undefined)
  return next
}

function describe(err: unknown): string {
  if (err && typeof err === 'object' && 'shortMessage' in err && typeof err.shortMessage === 'string') {
    return err.shortMessage
  }
  return err instanceof Error ? err.message : String(err)
}

async function send(
  functionName: 'open' | 'decide' | 'cancel' | 'refund',
  args: readonly unknown[],
): Promise<Hex> {
  return enqueue(async () => {
    const { account, publicClient, walletClient } = clients()
    try {
      // Simulate first: a revert comes back with the contract's custom error
      // name instead of a gas estimation failure.
      const { request } = await publicClient.simulateContract({
        address: escrowAddress(),
        abi: ESCROW_ABI,
        functionName,
        args: args as never,
        account,
      })
      const hash = await walletClient.writeContract(request)
      const receipt = await publicClient.waitForTransactionReceipt({ hash })
      if (receipt.status !== 'success') throw new EscrowError(`${functionName} reverted`, hash)
      return hash
    } catch (err) {
      if (err instanceof EscrowError) throw err
      throw new EscrowError(`escrow ${functionName} failed`, describe(err))
    }
  })
}

export async function getReview(submissionId: string) {
  const { publicClient } = clients()
  const r = await publicClient.readContract({
    address: escrowAddress(),
    abi: ESCROW_ABI,
    functionName: 'getReview',
    args: [escrowId(submissionId)],
  })
  return {
    artist: r.artist,
    curator: r.curator,
    amount: r.amount.toString(),
    deadline: new Date(Number(r.deadline) * 1000).toISOString(),
    status: STATUS[r.status] ?? 'none',
    feeBps: r.feeBps,
    accepted: r.accepted,
  }
}

export function openReview(input: {
  submissionId: string
  artist: Address
  curator: Address
  amountAtomic: string
  deadline: Date
}): Promise<Hex> {
  return send('open', [
    escrowId(input.submissionId),
    input.artist,
    input.curator,
    BigInt(input.amountAtomic),
    BigInt(Math.floor(input.deadline.getTime() / 1000)),
  ])
}

/** Pay the curator for a valid decision. The feedback hash is recorded onchain with it. */
export const decideReview = (submissionId: string, accepted: boolean, feedbackHash: Hex): Promise<Hex> =>
  send('decide', [escrowId(submissionId), accepted, feedbackHash])
/** Refund the artist in full before any decision. */
export const cancelReview = (submissionId: string): Promise<Hex> => send('cancel', [escrowId(submissionId)])
export const refundReview = (submissionId: string): Promise<Hex> => send('refund', [escrowId(submissionId)])

export function explorerTx(hash: string | null): string | null {
  return hash ? `https://sepolia.basescan.org/tx/${hash}` : null
}

export function explorerAddress(address: string): string {
  return `https://sepolia.basescan.org/address/${address}`
}
