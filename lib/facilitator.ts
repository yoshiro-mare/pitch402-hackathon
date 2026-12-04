/**
 * x402 facilitator, run inside this server.
 *
 * A facilitator verifies an x402 payment signature and settles it: it submits
 * the buyer's signed USDC transferWithAuthorization onchain and pays the gas.
 * The public one at x402.org pays that gas from a shared wallet, and when that
 * wallet runs dry every settlement fails with "gas required exceeds allowance".
 * That happened on Base Sepolia while v2 was being built.
 *
 * Settling is not a privileged act: the signature already fixes who pays whom
 * and how much, so whoever submits it cannot change the payment. Running it
 * here means our own operator wallet pays the gas and nothing outside our
 * control can stop a sale. Enable with X402_FACILITATOR=self.
 */
import { x402Facilitator } from '@x402/core/facilitator'
import type { FacilitatorClient } from '@x402/core/server'
import { toFacilitatorEvmSigner } from '@x402/evm'
import { registerExactEvmScheme } from '@x402/evm/exact/facilitator'
import { operatorConfigured, operatorWalletClient } from '@/lib/escrow'

export function selfFacilitatorEnabled(): boolean {
  return process.env.X402_FACILITATOR?.trim() === 'self' && operatorConfigured()
}

type Globals = { client?: FacilitatorClient }
const globalForFacilitator = globalThis as unknown as { __pitch402Facilitator?: Globals }
const shared = (globalForFacilitator.__pitch402Facilitator ??= {})

export function selfFacilitator(networks: string[]): FacilitatorClient {
  if (shared.client) return shared.client
  const wallet = operatorWalletClient()
  const signer = toFacilitatorEvmSigner(
    { ...(wallet as unknown as Parameters<typeof toFacilitatorEvmSigner>[0]), address: wallet.account.address },
    // Stay well inside a serverless request deadline.
    { confirmationTimeoutMs: 30_000 },
  )
  const facilitator = new x402Facilitator()
  registerExactEvmScheme(facilitator, { signer, networks: networks as `${string}:${string}`[] })
  shared.client = {
    verify: (payload, requirements) => facilitator.verify(payload, requirements),
    settle: (payload, requirements) => facilitator.settle(payload, requirements),
    getSupported: async () => facilitator.getSupported() as Awaited<ReturnType<FacilitatorClient['getSupported']>>,
  }
  return shared.client
}
