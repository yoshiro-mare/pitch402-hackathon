-- v3: pay for a decision, not a placement. See docs/REVIEWS.md. Re-runnable.
--
-- The artist pays for a review. The curator is paid for a valid decision,
-- accept or decline; accepting adds the track to their playlist. A review with
-- no valid decision is refunded in full. Prices no longer depend on the slot
-- number or a term.

-- 1. New statuses. 'declined' is a v3 rejection (curator paid, feedback given);
--    v2 'rejected' rows (curator unpaid, artist refunded) keep their meaning.
--    'cancelled' is a refund before any decision.
alter table spots drop constraint if exists spots_status_valid;
alter table spots add constraint spots_status_valid
  check (status in ('pending_review', 'accepted', 'declined', 'cancelled', 'expired',
                    'placed', 'rejected', 'completed', 'legacy'));

-- 2. The decision, the artist's rating of it, and the artist's AI disclosure.
alter table spots add column if not exists feedback        jsonb;        -- {accepted, text, fit_rating, hash}
alter table spots add column if not exists artist_rating   smallint;
alter table spots add column if not exists artist_rated_at timestamptz;
alter table spots add column if not exists ai_usage        text not null default 'not_stated';

alter table spots drop constraint if exists spots_artist_rating_valid;
alter table spots add constraint spots_artist_rating_valid
  check (artist_rating is null or artist_rating between 1 and 5);
alter table spots drop constraint if exists spots_ai_usage_valid;
alter table spots add constraint spots_ai_usage_valid
  check (ai_usage in ('none', 'assisted', 'generated', 'not_stated'));

-- 3. A decided review used the curator's time, so it keeps its slot in its
--    cycle. Refunded reviews (cancelled, expired, v2 rejected) give it back.
--    No existing row is 'declined', so rebuilding the index cannot collide.
drop index if exists spots_one_holder_per_spot;
create unique index if not exists spots_one_holder_per_spot
  on spots (playlist_id, holds_cycle, spot)
  where status in ('pending_review', 'accepted', 'declined', 'placed', 'legacy');

drop index if exists spots_unfinished;
create index if not exists spots_unfinished on spots (status, deadline)
  where status = 'pending_review';

-- The daily check now also watches accepted v3 tracks for 30 days.
drop index if exists spots_term_work;
create index if not exists spots_term_work on spots (status)
  where status in ('placed', 'completed', 'accepted');

-- 4. Playlists: one flat review price, genre tags, and an AI-music policy.
--    The v2 columns tiers and term_multipliers stay for history; nothing reads them.
alter table playlists add column if not exists review_price text;
alter table playlists add column if not exists genres       text[] not null default '{}';
alter table playlists add column if not exists ai_policy    text   not null default 'open';
alter table playlists drop constraint if exists playlists_ai_policy_valid;
alter table playlists add constraint playlists_ai_policy_valid
  check (ai_policy in ('open', 'disclosed', 'no_generated', 'no_ai'));

-- 5. Cycle change. Only reviews still waiting for a decision roll into the
--    next cycle; v3 decisions stay in the cycle they used. v2 placements keep
--    the paid term they bought, exactly as before.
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
     and (status = 'pending_review'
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

revoke all on function pitch402_advance_cycle(text, integer, integer, timestamptz) from public, anon, authenticated;
grant execute on function pitch402_advance_cycle(text, integer, integer, timestamptz) to service_role;
