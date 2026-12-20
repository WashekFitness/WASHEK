-- ============================================================
-- WASHEK — Migration 024: Per-Plan Free Trial Tracking & Hardening
-- ============================================================
-- Replaces single-global-trial restriction with independent
-- 7-day free trial tracking per paid tier (Progress, Performance, Elite).
-- An athlete may receive at most one 7-day trial per tier, never twice
-- on the same tier, while still protecting all trial flags from client reset.

alter table public.profiles
  add column if not exists trial_used_progress boolean not null default false,
  add column if not exists trial_used_performance boolean not null default false,
  add column if not exists trial_used_elite boolean not null default false;

-- Safe backfill for existing active/past profiles where tier is known
update public.profiles
set
  trial_used_progress = coalesce(trial_used_progress, false)
    or lower(coalesce(subscription_plan, '')) = 'progress'
    or stripe_price_id = 'price_1TTYrbRuQpZftYKRoSyLbQ0c',
  trial_used_performance = coalesce(trial_used_performance, false)
    or lower(coalesce(subscription_plan, '')) = 'performance'
    or stripe_price_id = 'price_1TTYs8RuQpZftYKR8ZzpNg7x',
  trial_used_elite = coalesce(trial_used_elite, false)
    or lower(coalesce(subscription_plan, '')) = 'elite'
    or stripe_price_id in ('price_1UMu52RuQpZftYKRmxHnmglG', 'price_1TTYsWRuQpZftYKRKIm8V10E');

-- Keep legacy aggregate flags true whenever any tier trial was consumed
update public.profiles
set
  has_used_trial = coalesce(has_used_trial, false)
    or coalesce(trial_used, false)
    or coalesce(trial_used_progress, false)
    or coalesce(trial_used_performance, false)
    or coalesce(trial_used_elite, false),
  trial_used = coalesce(has_used_trial, false)
    or coalesce(trial_used, false)
    or coalesce(trial_used_progress, false)
    or coalesce(trial_used_performance, false)
    or coalesce(trial_used_elite, false);

create or replace function public.protect_subscription_fields()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is not null and auth.uid() = old.id then
    -- Authenticated browser callers can never clear any per-plan or legacy trial flag
    new.trial_used_progress := coalesce(old.trial_used_progress, false)
      or (lower(coalesce(old.subscription_plan, '')) = 'progress');
    new.trial_used_performance := coalesce(old.trial_used_performance, false)
      or (lower(coalesce(old.subscription_plan, '')) = 'performance');
    new.trial_used_elite := coalesce(old.trial_used_elite, false)
      or (lower(coalesce(old.subscription_plan, '')) = 'elite');

    new.has_used_trial := coalesce(old.has_used_trial, false)
      or coalesce(old.trial_used, false)
      or new.trial_used_progress
      or new.trial_used_performance
      or new.trial_used_elite;
    new.trial_used := new.has_used_trial;

    if new.subscription_plan = 'free' or new.subscription_status in ('canceled', 'inactive') then
      new.subscription_plan := 'free';
      new.subscription_status := 'canceled';
      new.stripe_subscription_id := null;
      new.stripe_price_id := null;
      new.subscription_grace_until := null;
      new.subscription_cancelled_at := coalesce(new.subscription_cancelled_at, now());
    else
      new.subscription_plan := old.subscription_plan;
      new.subscription_status := old.subscription_status;
      new.stripe_customer_id := old.stripe_customer_id;
      new.stripe_subscription_id := old.stripe_subscription_id;
      new.stripe_price_id := old.stripe_price_id;
      new.subscription_grace_until := old.subscription_grace_until;
      new.subscription_updated_at := old.subscription_updated_at;
      new.subscription_cancelled_at := old.subscription_cancelled_at;
    end if;
  end if;

  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists protect_subscription_fields_trigger on public.profiles;
create trigger protect_subscription_fields_trigger
before update on public.profiles
for each row execute function public.protect_subscription_fields();
