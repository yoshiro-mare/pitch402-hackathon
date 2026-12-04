-- v2: paid review with escrow. See docs/ESCROW.md. Re-runnable.

-- A spot row is now a submission with a review lifecycle.
alter table spots add column if not exists status          text;
alter table spots add column if not exists payer           text;
alter table spots add column if not exists curator_wallet  text;
alter table spots add column if not exists deadline        timestamptz;
alter table spots add column if not exists escrow_open_tx  text;
alter table spots add column if not exists escrow_close_tx text;
alter table spots add column if not exists decided_at      timestamptz;
alter table spots add column if not exists status_reason   text;

-- Rows sold under v1 were paid placements with no escrow.
update spots set status = 'legacy' where status is null;
alter table spots alter column status set default 'pending_review';
alter table spots alter column status set not null;

do $$ begin
  alter table spots add constraint spots_status_valid
    check (status in ('pending_review', 'accepted', 'placed', 'rejected', 'expired', 'legacy'));
exception when duplicate_object then null; end $$;

-- One buyer per spot still holds, but only among submissions that hold the
-- spot. A rejected or expired review frees it for the next buyer. A partial
-- unique index raises the same unique violation (23505) the API already turns
-- into a 409 before x402 settles anything.
alter table spots drop constraint if exists spots_one_buyer_per_spot;
create unique index if not exists spots_one_active_buyer_per_spot
  on spots (playlist_id, cycle, spot)
  where status in ('pending_review', 'accepted', 'placed', 'legacy');

-- The cron sweep looks for reviews still waiting on someone.
create index if not exists spots_unfinished on spots (status, deadline)
  where status in ('pending_review', 'accepted');

-- Where an accepted review pays out. Null falls back to PITCH402_CURATOR_WALLET.
alter table playlists add column if not exists curator_wallet text;
