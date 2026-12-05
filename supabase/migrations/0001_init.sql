-- BheedMeter schema. Run in the Supabase SQL editor (or `supabase db push`).
-- The app talks to these tables only from server routes using the service-role key,
-- so RLS is enabled with no public policies (anon/authenticated clients get nothing).

create table if not exists public.tickets (
  ticket_id      text primary key,
  station_id     text not null,
  destination_id text not null,
  direction      text not null check (direction in ('towards_maan', 'towards_pcmc')),
  platform       text not null,
  language       text not null default 'en' check (language in ('en', 'mr', 'hi')),
  phone          text,
  created_at     text not null
);

create table if not exists public.cameras (
  camera_id   text primary key,
  name        text not null,
  train_id    text not null,
  coach_no    int  not null check (coach_no between 1 and 3),
  source_type text not null check (source_type in ('upload', 'rtsp')),
  rtsp_url    text,
  seat_zones  jsonb,
  doors       jsonb,
  created_at  text not null
);
create index if not exists cameras_train_idx on public.cameras (train_id);

-- Latest aggregated reading per coach (from the inference server / manager uploads).
-- No video is ever stored — only these JSON summaries.
create table if not exists public.coach_readings (
  train_id    text not null,
  coach_no    int  not null,
  camera_id   text not null,
  people      int  not null,
  seats_total int  not null,
  seats_free  int  not null,
  load_pct    real not null,
  level       text not null check (level in ('low', 'medium', 'high', 'crush')),
  doors       jsonb not null default '[]'::jsonb,
  alerts      jsonb not null default '[]'::jsonb,
  updated_at  text not null,
  primary key (train_id, coach_no)
);

alter table public.tickets        enable row level security;
alter table public.cameras        enable row level security;
alter table public.coach_readings enable row level security;

insert into public.tickets (ticket_id, station_id, destination_id, direction, platform, language, phone, created_at)
values ('DEMO-TICKET-001', 'CIVIL_COURT', 'MAAN', 'towards_maan', '2', 'mr', null, '2026-12-05T11:15:00+05:30')
on conflict (ticket_id) do nothing;
