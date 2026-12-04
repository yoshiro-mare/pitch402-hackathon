-- v2 step 2: curator accounts, wallet sign-in, agent keys, per-playlist pricing.
-- See docs/CURATORS.md. Re-runnable.

-- A curator is a wallet. Signing in with it (SIWE) is the only way to create one.
create table if not exists curators (
  id          text primary key,
  wallet      text not null unique,          -- lowercase 0x address
  name        text,
  created_at  timestamptz not null default now()
);

-- Bearer credentials. Only the sha256 of a token is stored, never the token.
--   session: issued by wallet sign-in, expires after 7 days
--   agent:   minted by a signed-in curator for their own agent, until revoked
create table if not exists curator_tokens (
  token_hash   text primary key,
  curator_id   text not null references curators(id) on delete cascade,
  kind         text not null check (kind in ('session', 'agent')),
  label        text,
  prefix       text not null,                -- first characters, so a curator can tell keys apart
  created_at   timestamptz not null default now(),
  expires_at   timestamptz,
  revoked_at   timestamptz,
  last_used_at timestamptz
);
create index if not exists curator_tokens_by_curator on curator_tokens (curator_id);

-- One-time SIWE nonces. A signature over a nonce not in here, or one already used, is refused.
create table if not exists siwe_nonces (
  nonce       text primary key,
  created_at  timestamptz not null default now()
);

-- Playlists belong to a curator and carry their own prices.
alter table playlists add column if not exists curator_id       text references curators(id);
alter table playlists add column if not exists tiers            jsonb;  -- {"top":"10","front":"5",...}; null = defaults
alter table playlists add column if not exists term_multipliers jsonb;  -- {"cycle":1,"3m":3,"1y":10}; null = defaults

-- The demo playlist belongs to the project's own curator wallet.
insert into curators (id, wallet, name)
values ('cur_demo', '0x691870275da1de4236f6f5ca03bf9b44837917b5', 'Pitch402 demo curator')
on conflict (wallet) do nothing;

update playlists
   set curator_id = (select id from curators where wallet = '0x691870275da1de4236f6f5ca03bf9b44837917b5'),
       curator_wallet = coalesce(curator_wallet, '0x691870275DA1DE4236f6f5Ca03Bf9B44837917B5')
 where id = 'demo' and curator_id is null;

alter table curators       enable row level security;
alter table curator_tokens enable row level security;
alter table siwe_nonces    enable row level security;
