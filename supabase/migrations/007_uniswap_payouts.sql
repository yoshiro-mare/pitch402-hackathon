-- Curators choose what they are paid in; each decision records how it was paid.
-- See docs/UNISWAP.md. Re-runnable.
--
-- playlists.payout_token: USDC (plain decide) or ETH / WETH, swapped through
-- Uniswap by PitchEscrow v4 decideWithSwap. The platform fee is always USDC.
--
-- spots.payout: {token, status, usdc_in, amount_out, min_out, reason}
-- status: usdc | swapped | fell_back. fell_back means the curator was paid the
-- full share in USDC because the swap could not be built or did not meet its
-- minimum (PayoutSwapFailed onchain).
--
-- Reads work before this runs (payout_token reads as USDC, payout as not
-- recorded); choosing ETH or WETH needs it.

alter table playlists add column if not exists payout_token text not null default 'USDC';
alter table playlists drop constraint if exists playlists_payout_token_valid;
alter table playlists add constraint playlists_payout_token_valid
  check (payout_token in ('USDC', 'ETH', 'WETH'));

alter table spots add column if not exists payout jsonb;
alter table spots drop constraint if exists spots_payout_valid;
alter table spots add constraint spots_payout_valid check (
  payout is null or (
    payout->>'token' in ('USDC', 'ETH', 'WETH')
    and payout->>'status' in ('usdc', 'swapped', 'fell_back')
  )
);
