-- v2 step 4: fixed 30-day cycles, 3m/1y rollover, term checks, next-cycle waitlist.
-- See docs/CYCLES.md. Re-runnable.

-- When the current cycle opened. Existing playlists start their cycle now.
alter table playlists add column if not exists cycle_started_at timestamptz not null default now();

-- A submission keeps `cycle` (the cycle it was bought in) and gains
-- `holds_cycle` (the cycle it holds its spot in now). They differ once a 3m/1y
-- placement, or a review still in progress, rolls into the next cycle.
alter table spots add column if not exists holds_cycle      integer;
alter table spots add column if not exists last_cycle       integer;     -- last cycle the paid term covers
alter table spots add column if not exists term_checked_at  timestamptz; -- daily term check
alter table spots add column if not exists term_present     boolean;     -- what that check found
alter table spots add column if not exists removed_early_at timestamptz; -- first time found missing; never cleared

update spots set holds_cycle = cycle where holds_cycle is null;
alter table spots alter column holds_cycle set not null;

-- Placements made before this migration: their term starts at the cycle they were bought in.
update spots
   set last_cycle = cycle + case term when '3m' then 2 when '1y' then 11 else 0 end
 where last_cycle is null and status in ('placed', 'legacy');

-- New terminal status: a placement whose paid term has ended.
alter table spots drop constraint if exists spots_status_valid;
alter table spots add constraint spots_status_valid
  check (status in ('pending_review', 'accepted', 'placed', 'rejected', 'expired', 'completed', 'legacy'));

-- One holder per spot per cycle, now counted on the cycle a submission holds,
-- so a rolled-over 1y placement blocks its spot number in every cycle it covers.
drop index if exists spots_one_active_buyer_per_spot;
create unique index if not exists spots_one_holder_per_spot
  on spots (playlist_id, holds_cycle, spot)
  where status in ('pending_review', 'accepted', 'placed', 'legacy');

create index if not exists spots_by_holds_cycle on spots (playlist_id, holds_cycle, spot);

-- The daily term sweep reads placements that are live, or finished but still on Spotify.
create index if not exists spots_term_work on spots (status)
  where status in ('placed', 'completed');

-- Next-cycle waitlist. Free to join; one entry per wallet per cycle.
create table if not exists waitlist (
  id          text primary key,
  playlist_id text not null references playlists(id) on delete cascade,
  cycle       integer not null,                 -- the cycle this entry waits for
  wallet      text not null,                    -- lowercase 0x address
  track_uri   text not null,
  term        text not null,
  contact     text,                             -- optional, shown to the curator only
  created_at  timestamptz not null default now(),
  status      text not null default 'waiting' check (status in ('waiting', 'claimed')),
  receipt_id  text                              -- the purchase that used the priority
);
create unique index if not exists waitlist_one_per_wallet on waitlist (playlist_id, cycle, wallet);
create index if not exists waitlist_by_cycle on waitlist (playlist_id, cycle, created_at);
alter table waitlist enable row level security;

-- Move a playlist from cycle p_from to p_to in one transaction.
--   * reviews still in progress keep their spot number in the new cycle
--   * placements whose term covers p_to roll over, keeping their spot number
--   * placements whose term has ended become 'completed' (the app then takes
--     the track off Spotify)
-- The playlist row is locked first, so concurrent callers serialize, and a
-- caller that arrives second finds the cycle already moved and does nothing.
create or replace function pitch402_advance_cycle(p_playlist text, p_from integer, p_to integer, p_started timestamptz)
returns integer
language plpgsql
as $$
declare
  current_cycle integer;
begin
  select cycle into current_cycle from playlists where id = p_playlist for update;
  if current_cycle is null or current_cycle <> p_from or p_to <= p_from then
    return current_cycle;
  end if;

  update spots set holds_cycle = p_to
   where playlist_id = p_playlist and holds_cycle = p_from
     and (status in ('pending_review', 'accepted')
          or (status in ('placed', 'legacy') and coalesce(last_cycle, holds_cycle) >= p_to));

  update spots set status = 'completed',
                   status_reason = 'term served through cycle ' || coalesce(last_cycle, holds_cycle)
   where playlist_id = p_playlist and holds_cycle = p_from
     and status in ('placed', 'legacy');

  update playlists
     set cycle = p_to,
         cycle_started_at = p_started,
         status = case when status = 'closed' then 'closed' else 'open' end
   where id = p_playlist;

  return p_to;
end;
$$;

-- A sale must land in the playlist's current cycle. The buy route reads the
-- cycle a moment before inserting; if the cycle moved in between, the insert
-- is refused with SQLSTATE P0402 and the API answers 409 cycle_changed before
-- x402 settles anything. FOR SHARE waits for an advance that holds the lock.
create or replace function pitch402_spot_in_current_cycle()
returns trigger
language plpgsql
as $$
declare
  current_cycle integer;
begin
  -- Code from before this migration does not send holds_cycle. Filling it in
  -- here lets the migration run before the new code is deployed.
  if new.holds_cycle is null then
    new.holds_cycle := new.cycle;
  end if;
  select cycle into current_cycle from playlists where id = new.playlist_id for share;
  if current_cycle is distinct from new.holds_cycle then
    raise exception 'cycle changed: playlist % is in cycle %, sale was for %', new.playlist_id, current_cycle, new.holds_cycle
      using errcode = 'P0402';
  end if;
  return new;
end;
$$;

drop trigger if exists spots_in_current_cycle on spots;
create trigger spots_in_current_cycle before insert on spots
  for each row execute function pitch402_spot_in_current_cycle();

-- Only the server (service role) calls these.
revoke all on function pitch402_advance_cycle(text, integer, integer, timestamptz) from public, anon, authenticated;
grant execute on function pitch402_advance_cycle(text, integer, integer, timestamptz) to service_role;
