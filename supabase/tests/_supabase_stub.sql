-- ローカル検証用: Supabase が提供する auth / storage / ロールの最小スタブ
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
end $$;

create schema if not exists auth;
-- Match Supabase schema access for invoker auth.uid() in RLS predicates.
grant usage on schema auth to anon,authenticated,service_role;
create table if not exists auth.users (id uuid primary key default gen_random_uuid(), email text);
create or replace function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create or replace function auth.role() returns text language sql stable as
  $$ select coalesce(nullif(current_setting('request.jwt.claim.role',true),''),nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'role') $$;

create schema if not exists storage;
create table if not exists storage.buckets (
  id text primary key,
  name text,
  public boolean default false,
  file_size_limit bigint,
  allowed_mime_types text[]
);
create table if not exists storage.objects (
  id uuid primary key default gen_random_uuid(),
  bucket_id text references storage.buckets(id),
  name text,
  metadata jsonb,
  -- 本番の Supabase と同じ列（2026-12-09、写真の版を読む app.item_photo_object_versions のため）
  version text,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);
alter table storage.objects enable row level security;

-- CI uses plain PostgreSQL. Keep the schema checks running without executing
-- Supabase's external scheduler or Vault integration in this disposable DB.
create schema if not exists cron;
create table cron.job (jobid bigint primary key, jobname text, schedule text, command text);
create function cron.unschedule(bigint) returns boolean language sql as 'select true';
create or replace function cron.schedule(text, text, text) returns bigint
language sql as $$ select 1::bigint $$;

create schema if not exists vault;
create table vault.secrets (id uuid primary key default gen_random_uuid(), name text, secret text);
create view vault.decrypted_secrets as select id,name,secret as decrypted_secret from vault.secrets;
create or replace function vault.create_secret(text, text) returns uuid
language sql as $$ select gen_random_uuid() $$;
