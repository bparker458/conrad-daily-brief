-- Conrad Dashboard, migration 005 (2026-12-01): media feeds.
-- ONE file to run, once, in the Supabase SQL editor. Additive only: two new
-- tables, nothing existing is altered. Every statement is idempotent.
--
-- media_sources  one row per podcast or channel Brad follows
-- media_items    one row per episode or video, with the summary written by
--                the refresh job (lib/media-refresh.ts). The dashboard only
--                reads this table; nothing on the read path calls a model.

create table if not exists media_sources (
  id              text primary key,                 -- short slug, e.g. 'all-in'
  name            text not null,                    -- shown on the dashboard
  kind            text not null default 'podcast',  -- 'podcast' | 'youtube'
  feed_url        text not null,                    -- podcast RSS or YouTube channel feed
  site_url        text,
  enabled         boolean not null default true,
  include_shorts  boolean not null default false,   -- YouTube only: skip Shorts unless true
  lookback_days   int not null default 7,           -- never ingest older items than this
  sort_order      int default 0,
  last_checked_at timestamptz,
  last_error      text,
  created_at      timestamptz default now()
);

create table if not exists media_items (
  id             text primary key,                  -- '<source id>:<guid or video id>'
  source_id      text not null references media_sources(id) on delete cascade,
  title          text not null,
  url            text,
  published_at   timestamptz not null,
  duration_secs  int,
  description    text not null default '',          -- show notes as the feed gives them
  summary        text not null default '',
  points         jsonb not null default '[]'::jsonb,
  summary_status text not null default 'pending',   -- pending | done | failed
  summary_attempts int not null default 0,          -- gives up after 3 failed tries
  summary_error  text,
  summary_model  text,
  summarized_at  timestamptz,
  created_at     timestamptz default now()
);

create index if not exists media_items_published_idx on media_items (published_at desc);
create index if not exists media_items_pending_idx   on media_items (summary_status)
  where summary_status = 'pending';

-- Same security posture as every other table: server-only via service role.
alter table media_sources enable row level security;
alter table media_items   enable row level security;
