-- ============================================================
-- WASHEK — Migration 023: Trial Flag Immutability Hardening
-- ============================================================
-- Ensures authenticated browser clients can NEVER reset has_used_trial
-- or trial_used during a profile update or self-cancellation.

create or replace function public.protect_subscription_fields()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is not null and auth.uid() = old.id then
    -- Never allow browser callers to clear trial consumption flags
    new.has_used_trial := coalesce(old.has_used_trial, false) or coalesce(old.trial_used, false);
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
