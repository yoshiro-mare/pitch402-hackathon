'use client'

/**
 * Paying a Pitch402 402 from a browser wallet.
 *
 * Same protocol the headless agent speaks, different signer. The agent holds
 * its own key and signs unattended; here a person approves each signature in
 * their browser wallet. Neither needs an account with us — the only difference is who
 * clicks.
 *
 * Worth knowing: the signature is an EIP-3009 `transferWithAuthorization`, not
 * a transaction. The wallet never broadcasts anything, so the buyer needs USDC
 * but no ETH, and the popup they approve says "signature request" rather than
 * asking them to confirm gas.
 */
import { createPublicClient, createWalletClient, custom, http, parseEther, type Hex } from 'viem'
import { baseSepolia } from 'viem/chains'
import { toClientEvmSigner } from '@x402/evm'
import { registerExactEvmScheme } from '@x402/evm/exact/client'
import { x402Client, wrapFetchWithPayment, decodePaymentResponseHeader } from '@x402/fetch'

export const BASE_SEPOLIA_CAIP2 = 'eip155:84532'
export const BASE_SEPOLIA_HEX = '0x14a34'
export const USDC = '0x036CbD53842c5426634e7929541eC2318f3dCF7e' as const
/** Uniswap Universal Router 2.1.2 on Base Sepolia (config/pitch402.config.ts, UNISWAP.universalRouter). */
export const UNIVERSAL_ROUTER = '0x8702463e73f74d0b6765aBceb314Ef07aCb92650' as const
/** Most ETH the page will send for one review's swap, the same cap as the buyer agent's default. */
const MAX_SWAP_ETH = '0.01'

type Eip1193 = {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>
  on?(event: string, handler: (...args: never[]) => void): void
  removeListener?(event: string, handler: (...args: never[]) => void): void
}

/**
 * Choosing a wallet: EIP-6963.
 *
 * `window.ethereum` holds whichever extension grabbed it last: with Rabby
 * installed that is Rabby, and MetaMask, Rainbow or Coinbase Wallet cannot be
 * reached. EIP-6963 has every installed wallet announce itself instead, so the
 * buyer or curator picks one. `window.ethereum` stays the fallback for wallets
 * that do not announce.
 */
export type WalletInfo = { uuid: string; name: string; icon: string; rdns: string }
export type WalletOption = { info: WalletInfo; provider: Eip1193 }

const announced = new Map<string, WalletOption>()
let chosen: Eip1193 | null = null
let picker: ((options: WalletOption[]) => Promise<WalletOption | null>) | null = null

if (typeof window !== 'undefined') {
  window.addEventListener('eip6963:announceProvider', (event) => {
    const detail = (event as CustomEvent<WalletOption>).detail
    if (detail?.info && detail.provider) announced.set(detail.info.rdns || detail.info.uuid, detail)
  })
  window.dispatchEvent(new Event('eip6963:requestProvider'))
}

/** Every wallet that announced itself. Asks again, in case one loaded late. */
export async function discoverWallets(): Promise<WalletOption[]> {
  if (typeof window === 'undefined') return []
  window.dispatchEvent(new Event('eip6963:requestProvider'))
  await new Promise((r) => setTimeout(r, 60))
  return [...announced.values()]
}

/** The WalletPicker component registers here; connect() asks it when there is a choice to make. */
export function registerWalletPicker(fn: typeof picker): () => void {
  picker = fn
  return () => {
    if (picker === fn) picker = null
  }
}

/** The wallet chosen in this tab, else the legacy injected one. */
export function injected(): Eip1193 | null {
  if (typeof window === 'undefined') return null
  return chosen ?? (window as unknown as { ethereum?: Eip1193 }).ethereum ?? null
}

/** Pick the wallet to use: ask when more than one is installed. */
async function chooseProvider(): Promise<Eip1193> {
  const options = await discoverWallets()
  if (options.length === 1) return options[0].provider
  if (options.length > 1) {
    if (!picker) return options[0].provider
    const pick = await picker(options)
    if (!pick) throw new WalletError('No wallet chosen.')
    return pick.provider
  }
  const legacy = (window as unknown as { ethereum?: Eip1193 }).ethereum
  if (!legacy) throw new WalletError('No browser wallet found. Install MetaMask, Rabby or Rainbow, or use the agent script.')
  return legacy
}

export class WalletError extends Error {}

/** Ask which wallet, ask it for an account, then make sure we are on the only chain that settles. */
export async function connect(): Promise<Hex> {
  const provider = await chooseProvider()
  chosen = provider

  const accounts = (await provider.request({ method: 'eth_requestAccounts' })) as Hex[]
  const address = accounts[0]
  if (!address) throw new WalletError('No account was shared.')

  const chainId = (await provider.request({ method: 'eth_chainId' })) as string
  if (chainId.toLowerCase() !== BASE_SEPOLIA_HEX) {
    try {
      await provider.request({
        method: 'wallet_switchEthereumChain',
        params: [{ chainId: BASE_SEPOLIA_HEX }],
      })
    } catch (err) {
      // 4902: the wallet does not know this chain yet. Offer to add it rather
      // than telling the buyer to go and configure a network by hand.
      if ((err as { code?: number }).code !== 4902) throw err
      await provider.request({
        method: 'wallet_addEthereumChain',
        params: [
          {
            chainId: BASE_SEPOLIA_HEX,
            chainName: 'Base Sepolia',
            nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
            rpcUrls: ['https://sepolia.base.org'],
            blockExplorerUrls: ['https://sepolia.basescan.org'],
          },
        ],
      })
    }
  }
  return address
}

const publicClient = () => createPublicClient({ chain: baseSepolia, transport: http() })

/** USDC balance in whole units, for telling a buyer why a payment would fail. */
export async function usdcBalance(address: Hex): Promise<number> {
  const raw = (await publicClient().readContract({
    address: USDC,
    abi: [
      {
        name: 'balanceOf',
        type: 'function',
        stateMutability: 'view',
        inputs: [{ name: 'account', type: 'address' }],
        outputs: [{ name: '', type: 'uint256' }],
      },
    ],
    functionName: 'balanceOf',
    args: [address],
  })) as bigint
  return Number(raw) / 1e6
}

/**
 * A fetch that answers 402 by signing with the connected wallet.
 *
 * `maxAmountPerPayment` is set from the quoted price rather than left at the
 * client's $1 default, which would silently refuse anything above spot 11. The
 * network list is explicit for the same reason it is in the agent: the
 * wildcard would sign on whatever chain a server named.
 */
export function payingFetch(address: Hex, maxUsdc: string): typeof fetch {
  const provider = injected()
  if (!provider) throw new WalletError('No browser wallet found.')

  const wallet = createWalletClient({ account: address, chain: baseSepolia, transport: custom(provider) })

  const signer = toClientEvmSigner(
    {
      address,
      signTypedData: (message) =>
        wallet.signTypedData({
          account: address,
          domain: message.domain,
          types: message.types,
          primaryType: message.primaryType,
          message: message.message,
        } as Parameters<typeof wallet.signTypedData>[0]),
    },
    publicClient(),
  )

  const client = new x402Client()
  client.setSpendControls({ maxAmountPerPayment: `$${maxUsdc}` })
  registerExactEvmScheme(client, { signer, networks: [BASE_SEPOLIA_CAIP2] })
  return wrapFetchWithPayment(fetch, client)
}

/** ETH balance in whole units. */
export async function ethBalance(address: Hex): Promise<number> {
  return Number(await publicClient().getBalance({ address })) / 1e18
}

/** The swap the quote hands back with `pay_with=ETH` (`payment.funding.transaction`). */
export type FundingTx = { to: string; data: Hex; value: string; chain_id: number }

/**
 * Pay with ETH: send the Uniswap swap the quote returned, from the buyer's own
 * wallet, and wait until it lands, so the USDC is there before the 402 is
 * signed. The swap pays the buyer, not the escrow: x402 still needs the
 * buyer's own signed USDC payment (docs/UNISWAP.md). Checked here as the agent
 * checks it: Universal Router only, Base Sepolia only, at most 0.01 ETH.
 */
export async function sendFundingSwap(address: Hex, tx: FundingTx): Promise<Hex> {
  const provider = injected()
  if (!provider) throw new WalletError('No browser wallet found.')
  if (tx.to.toLowerCase() !== UNIVERSAL_ROUTER.toLowerCase()) throw new WalletError(`Refusing a swap sent to ${tx.to}: not the Uniswap Universal Router.`)
  if (tx.chain_id !== 84532) throw new WalletError(`Refusing a swap on chain ${tx.chain_id}.`)
  if (BigInt(tx.value) > parseEther(MAX_SWAP_ETH)) throw new WalletError(`Refusing a swap above ${MAX_SWAP_ETH} ETH.`)

  const wallet = createWalletClient({ account: address, chain: baseSepolia, transport: custom(provider) })
  const hash = await wallet.sendTransaction({ account: address, chain: baseSepolia, to: tx.to as Hex, data: tx.data, value: BigInt(tx.value) })
  const receipt = await publicClient().waitForTransactionReceipt({ hash })
  if (receipt.status !== 'success') throw new WalletError(`The Uniswap swap reverted (${EXPLORER}/tx/${hash}). Prices moved: try again for a fresh quote.`)
  return hash
}

/** Human-readable reason a wallet refused, instead of a raw RPC error object. */
export function explain(err: unknown): string {
  const e = err as { code?: number; shortMessage?: string; message?: string; cause?: { code?: number } }
  // x402 wraps the wallet's error, so the 4001 can sit in `cause` or only in the text.
  if (e?.code === 4001 || e?.cause?.code === 4001 || /user (rejected|denied)/i.test(e?.message ?? '')) {
    return 'You rejected the request in your wallet. Nothing was charged.'
  }
  return e?.shortMessage ?? e?.message ?? 'Payment failed.'
}

export const EXPLORER = 'https://sepolia.basescan.org'

/**
 * The settlement transaction hash.
 *
 * Settlement runs after the handler returns, so the hash cannot be in the JSON
 * body — it arrives in this header instead. Cross-origin callers can read it
 * because the middleware names it in access-control-expose-headers.
 */
export function settlementTx(res: Response): string | null {
  const header = res.headers.get('payment-response')
  if (!header) return null
  try {
    const decoded = decodePaymentResponseHeader(header) as { transaction?: string } | null
    return decoded?.transaction ?? null
  } catch {
    return null
  }
}
