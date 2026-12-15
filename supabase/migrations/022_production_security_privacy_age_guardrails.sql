-- ============================================================
-- WASHEK — Migration 022: Production Security, Privacy, COPPA/18+ Age Gates,
-- Storage Hardening & Per-User Daily AI Rate Limiting
-- ============================================================

-- 1. Force progress photos & user-media storage buckets to strictly PRIVATE (never public)
insert into storage.buckets (id, name, public)
values ('user-media', 'user-media', false)
on conflict (id) do update set public = false;

update storage.buckets
set public = false
where id in ('user-media', 'washek-media', 'media', 'avatars');

-- Drop any permissive or legacy storage policies on user-media and avatars
drop policy if exists "user_media_select" on storage.objects;
drop policy if exists "user_media_insert" on storage.objects;
drop policy if exists "user_media_update" on storage.objects;
drop policy if exists "user_media_delete" on storage.objects;
drop policy if exists "user_media_select_own" on storage.objects;
drop policy if exists "user_media_insert_own" on storage.objects;
drop policy if exists "user_media_update_own" on storage.objects;
drop policy if exists "user_media_delete_own" on storage.objects;
drop policy if exists "avatars_select_own" on storage.objects;
drop policy if exists "avatars_insert_own" on storage.objects;
drop policy if exists "avatars_update_own" on storage.objects;
drop policy if exists "avatars_delete_own" on storage.objects;
drop policy if exists "Public Access" on storage.objects;

-- Enforce strict folder-scoped RLS on storage.objects: (storage.foldername(name))[1] = auth.uid()::text
create policy "user_media_select_own"
on storage.objects
for select
to authenticated
using (
  bucket_id = 'user-media'
  and (storage.foldername(name))[1] = auth.uid()::text
);

create policy "user_media_insert_own"
on storage.objects
for insert
to authenticated
with check (
  bucket_id = 'user-media'
  and (storage.foldername(name))[1] = auth.uid()::text
);

create policy "user_media_update_own"
on storage.objects
for update
to authenticated
using (
  bucket_id = 'user-media'
  and (storage.foldername(name))[1] = auth.uid()::text
)
with check (
  bucket_id = 'user-media'
  and (storage.foldername(name))[1] = auth.uid()::text
);

create policy "user_media_delete_own"
on storage.objects
for delete
to authenticated
using (
  bucket_id = 'user-media'
  and (storage.foldername(name))[1] = auth.uid()::text
);

create policy "avatars_select_own"
on storage.objects
for select
to authenticated
using (
  bucket_id = 'avatars'
  and (storage.foldername(name))[1] = auth.uid()::text
);

create policy "avatars_insert_own"
on storage.objects
for insert
to authenticated
with check (
  bucket_id = 'avatars'
  and (storage.foldername(name))[1] = auth.uid()::text
);

create policy "avatars_update_own"
on storage.objects
for update
to authenticated
using (
  bucket_id = 'avatars'
  and (storage.foldername(name))[1] = auth.uid()::text
)
with check (
  bucket_id = 'avatars'
  and (storage.foldername(name))[1] = auth.uid()::text
);

create policy "avatars_delete_own"
on storage.objects
for delete
to authenticated
using (
  bucket_id = 'avatars'
  and (storage.foldername(name))[1] = auth.uid()::text
);


-- 2. Ensure saved_meals and weight_history exist with ON DELETE CASCADE FKs & strict RLS
create table if not exists public.saved_meals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete cascade,
  created_by text,
  name text,
  meal_type text,
  calories numeric default 0,
  protein_g numeric default 0,
  carbs_g numeric default 0,
  fat_g numeric default 0,
  serving_size text,
  items jsonb default '[]'::jsonb,
  notes text,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

create table if not exists public.weight_history (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete cascade,
  created_by text,
  date date default current_date,
  weight_lbs numeric,
  created_at timestamptz default now()
);

create index if not exists saved_meals_user_created_idx on public.saved_meals(user_id, created_at desc);
create index if not exists weight_history_user_date_idx on public.weight_history(user_id, date desc);

-- Ensure strict owner-only RLS across ALL user tables
do $$
declare
  t text;
begin
  foreach t in array array[
    'workout_programs',
    'workout_logs',
    'nutrition_entries',
    'saved_meals',
    'weight_history',
    'progress_photos',
    'movement_baselines',
    'form_analyses',
    'kael_messages',
    'macros'
  ] loop
    if to_regclass(format('public.%I', t)) is not null then
      execute format('alter table public.%I enable row level security', t);
      execute format('drop policy if exists "owner_select" on public.%I', t);
      execute format('drop policy if exists "owner_insert" on public.%I', t);
      execute format('drop policy if exists "owner_update" on public.%I', t);
      execute format('drop policy if exists "owner_delete" on public.%I', t);
      execute format('create policy "owner_select" on public.%I for select to authenticated using (user_id = auth.uid())', t);
      execute format('create policy "owner_insert" on public.%I for insert to authenticated with check (user_id = auth.uid())', t);
      execute format('create policy "owner_update" on public.%I for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid())', t);
      execute format('create policy "owner_delete" on public.%I for delete to authenticated using (user_id = auth.uid())', t);
    end if;
  end loop;
end $$;

alter table public.profiles enable row level security;
drop policy if exists "profile_select_own" on public.profiles;
drop policy if exists "profile_insert_own" on public.profiles;
drop policy if exists "profile_update_own" on public.profiles;
drop policy if exists "profile_delete_own" on public.profiles;
create policy "profile_select_own" on public.profiles for select to authenticated using (id = auth.uid());
create policy "profile_insert_own" on public.profiles for insert to authenticated with check (id = auth.uid());
create policy "profile_update_own" on public.profiles for update to authenticated using (id = auth.uid()) with check (id = auth.uid());
create policy "profile_delete_own" on public.profiles for delete to authenticated using (id = auth.uid());

-- Enforce RLS on internal usage / billing lock tables too
do $$
declare
  u text;
begin
  foreach u in array array[
    'kael_usage',
    'weekly_update_usage',
    'stripe_checkout_locks'
  ] loop
    if to_regclass(format('public.%I', u)) is not null then
      execute format('alter table public.%I enable row level security', u);
      execute format('drop policy if exists "owner_select_usage" on public.%I', u);
      execute format('create policy "owner_select_usage" on public.%I for select to authenticated using (user_id = auth.uid())', u);
    end if;
  end loop;
end $$;

do $$
declare
  p text;
begin
  foreach p in array array[
    'program_week_generation',
    'program_week_generations'
  ] loop
    if to_regclass(format('public.%I', p)) is not null then
      execute format('alter table public.%I enable row level security', p);
      execute format('drop policy if exists "owner_select_prog_gen" on public.%I', p);
      execute format(
        'create policy "owner_select_prog_gen" on public.%I for select to authenticated using (exists (select 1 from public.workout_programs wp where wp.id = program_id and wp.user_id = auth.uid()))',
        p
      );
    end if;
  end loop;
end $$;

-- Ensure contact_messages cascades or clears on user deletion without leaving orphan PII
do $$
begin
  if exists (
    select 1
    from information_schema.table_constraints
    where constraint_schema = 'public'
      and table_name = 'contact_messages'
      and constraint_name = 'contact_messages_user_id_fkey'
  ) then
    alter table public.contact_messages drop constraint contact_messages_user_id_fkey;
  end if;
  alter table public.contact_messages
    add constraint contact_messages_user_id_fkey
    foreign key (user_id) references auth.users(id) on delete cascade;
exception when others then
  null;
end $$;


-- 3. Profiles: Legal / Age / Birth-Year / AI Photo Consent columns & COPPA Under-13 Server-Side Block
alter table public.profiles add column if not exists birth_year integer;
alter table public.profiles add column if not exists dob date;
alter table public.profiles add column if not exists ai_photo_consent_at timestamptz;
alter table public.profiles add column if not exists terms_accepted_at timestamptz;
alter table public.profiles add column if not exists privacy_accepted_at timestamptz;
alter table public.profiles add column if not exists legal_version text;
alter table public.profiles add column if not exists parent_consent_accepted boolean default false;
alter table public.profiles add column if not exists health_waiver_accepted boolean default false;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.profiles'::regclass
      and conname = 'profiles_min_age_coppa_check'
  ) then
    alter table public.profiles
      add constraint profiles_min_age_coppa_check
      check (age is null or (age >= 13 and age <= 125)) not valid;
  end if;
end $$;

create or replace function public.enforce_coppa_minimum_age()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  derived_age integer;
  current_yr integer := extract(year from current_date)::integer;
begin
  if new.age is not null then
    if new.age < 13 or new.age > 125 then
      raise exception 'COPPA_UNDER_13: Users must be at least 13 years old to create or maintain an account.'
        using errcode = '22023';
    end if;
  end if;

  if new.dob is not null then
    derived_age := extract(year from age(current_date, new.dob))::integer;
    if derived_age < 13 or derived_age > 125 then
      raise exception 'COPPA_UNDER_13: Users must be at least 13 years old to create or maintain an account.'
        using errcode = '22023';
    end if;
    if new.age is null then
      new.age := derived_age;
    end if;
    if new.birth_year is null then
      new.birth_year := extract(year from new.dob)::integer;
    end if;
  end if;

  if new.birth_year is not null then
    if (current_yr - new.birth_year) < 13 or (current_yr - new.birth_year) > 125 then
      raise exception 'COPPA_UNDER_13: Users must be at least 13 years old to create or maintain an account.'
        using errcode = '22023';
    end if;
    if new.age is null then
      new.age := current_yr - new.birth_year;
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists enforce_coppa_minimum_age_trigger on public.profiles;
create trigger enforce_coppa_minimum_age_trigger
before insert or update on public.profiles
for each row execute function public.enforce_coppa_minimum_age();

-- Update auth.users -> profiles bootstrap trigger so age/birth_year/dob from signup metadata
-- is also validated immediately at the Postgres layer on signup.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  meta_age_raw text := nullif(trim(coalesce(new.raw_user_meta_data ->> 'age', '')), '');
  meta_birth_year_raw text := nullif(trim(coalesce(new.raw_user_meta_data ->> 'birth_year', '')), '');
  meta_dob_raw text := nullif(trim(coalesce(new.raw_user_meta_data ->> 'dob', '')), '');
  parsed_age integer := null;
  parsed_birth_year integer := null;
  parsed_dob date := null;
begin
  if meta_age_raw ~ '^\d{1,3}$' then
    parsed_age := meta_age_raw::integer;
  end if;
  if meta_birth_year_raw ~ '^\d{4}$' then
    parsed_birth_year := meta_birth_year_raw::integer;
  end if;
  if meta_dob_raw ~ '^\d{4}-\d{2}-\d{2}$' then
    parsed_dob := meta_dob_raw::date;
  end if;

  insert into public.profiles (
    id,
    email,
    first_name,
    last_name,
    full_name,
    role,
    age,
    birth_year,
    dob,
    onboarded,
    subscription_plan,
    subscription_status
  )
  values (
    new.id,
    new.email,
    coalesce(new.raw_user_meta_data ->> 'first_name', ''),
    coalesce(new.raw_user_meta_data ->> 'last_name', ''),
    coalesce(
      nullif(trim(coalesce(new.raw_user_meta_data ->> 'full_name', '')), ''),
      coalesce(new.raw_user_meta_data ->> 'first_name', '')
    ),
    'athlete',
    parsed_age,
    parsed_birth_year,
    parsed_dob,
    false,
    'free',
    'inactive'
  )
  on conflict (id) do nothing;

  return new;
end;
$$;


-- 4. Atomic Per-User Daily AI Rate Limiting Table & SECURITY DEFINER RPC
create table if not exists public.daily_ai_usage (
  user_id uuid not null references auth.users(id) on delete cascade,
  usage_date date not null default current_date,
  request_count integer not null default 0,
  updated_at timestamptz not null default now(),
  primary key (user_id, usage_date)
);

alter table public.daily_ai_usage enable row level security;
-- No direct client policies on daily_ai_usage; mutations go strictly through SECURITY DEFINER RPC or service_role.

create or replace function public.claim_daily_ai_request(
  p_user_id uuid default null,
  p_limit integer default 180
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  effective_user_id uuid := coalesce(auth.uid(), p_user_id);
  safe_limit integer := greatest(coalesce(p_limit, 180), 1);
  today_utc date := (now() at time zone 'UTC')::date;
  current_used integer := 0;
begin
  if effective_user_id is null then
    raise exception 'Authentication required for AI usage.' using errcode = '42501';
  end if;

  insert into public.daily_ai_usage (user_id, usage_date, request_count, updated_at)
  values (effective_user_id, today_utc, 0, now())
  on conflict (user_id, usage_date) do nothing;

  select request_count
  into current_used
  from public.daily_ai_usage
  where user_id = effective_user_id
    and usage_date = today_utc
  for update;

  if coalesce(current_used, 0) >= safe_limit then
    return jsonb_build_object(
      'allowed', false,
      'used', current_used,
      'limit', safe_limit,
      'remaining', 0,
      'usageDate', today_utc::text
    );
  end if;

  current_used := coalesce(current_used, 0) + 1;

  update public.daily_ai_usage
  set
    request_count = current_used,
    updated_at = now()
  where user_id = effective_user_id
    and usage_date = today_utc;

  return jsonb_build_object(
    'allowed', true,
    'used', current_used,
    'limit', safe_limit,
    'remaining', greatest(safe_limit - current_used, 0),
    'usageDate', today_utc::text
  );
end;
$$;

revoke all on function public.claim_daily_ai_request(uuid, integer) from public, anon;
grant execute on function public.claim_daily_ai_request(uuid, integer) to authenticated, service_role;
