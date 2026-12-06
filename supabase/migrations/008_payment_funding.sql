-- How the artist funded a payment: a Uniswap swap of ETH into the review price,
-- sent from the paying wallet just before the x402 payment. See docs/UNISWAP.md.
-- Re-runnable.
--
-- spots.funding: {token, tx, amount_in, usdc_out, swapped_at}
-- Written only after the swap is checked onchain (lib/funding.ts): sent by the
-- payer to the Universal Router on Base Sepolia, succeeded, and delivered at
-- least the price in USDC to the payer. Null for plain USDC payments.
--
-- Reads work before this runs (funding reads as not recorded); recording a
-- swap needs it.

alter table spots add column if not exists funding jsonb;
alter table spots drop constraint if exists spots_funding_valid;
alter table spots add constraint spots_funding_valid check (
  funding is null or (funding->>'token' in ('ETH') and funding->>'tx' like '0x%')
);
create unique index if not exists spots_funding_tx_unique on spots ((funding->>'tx')) where funding is not null;
