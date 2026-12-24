create table if not exists public.demo_bridge_accounts (
  login text primary key check (login ~ '^[0-9]{1,20}$'),
  state jsonb not null,
  updated_at bigint not null
);

create table if not exists public.demo_bridge_settings (
  key text primary key,
  value text not null
);

alter table public.demo_bridge_accounts enable row level security;
alter table public.demo_bridge_settings enable row level security;

revoke all on public.demo_bridge_accounts from anon, authenticated;
revoke all on public.demo_bridge_settings from anon, authenticated;
grant all on public.demo_bridge_accounts to service_role;
grant all on public.demo_bridge_settings to service_role;

create or replace function public.sync_demo_bridge_account(p_login text, p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  previous_state jsonb;
  next_state jsonb;
  previous_version bigint;
  incoming_version bigint;
  saved_version bigint;
  now_version bigint := floor(extract(epoch from clock_timestamp()) * 1000)::bigint;
begin
  if p_login !~ '^[0-9]{1,20}$'
    or p_payload->>'accountKind' <> 'demo'
    or p_payload->>'login' <> p_login
    or jsonb_typeof(p_payload->'balance') <> 'number' then
    raise exception 'Invalid Demo account update';
  end if;

  insert into public.demo_bridge_accounts(login, state, updated_at)
  values (
    p_login,
    jsonb_build_object(
      'accountKind', 'demo',
      'login', p_login,
      'balance', 500,
      'equity', 500,
      'freeMargin', 500,
      'profit', 0,
      'positions', jsonb_build_array(),
      'pending', jsonb_build_array(),
      'balanceUpdatedAt', 0
    ),
    0
  )
  on conflict (login) do nothing;

  select state into previous_state
  from public.demo_bridge_accounts
  where login = p_login
  for update;

  previous_version := coalesce((previous_state->>'balanceUpdatedAt')::bigint, 0);
  incoming_version := coalesce(
    nullif(p_payload->>'balanceUpdatedAt', '')::bigint,
    now_version
  );
  next_state := previous_state || p_payload;

  if incoming_version < previous_version then
    next_state := next_state || jsonb_build_object(
      'balance', previous_state->'balance',
      'balanceUpdatedAt', previous_version
    );
  else
    if p_payload->'balance' is distinct from previous_state->'balance' then
      saved_version := greatest(now_version, incoming_version);
    else
      saved_version := greatest(previous_version, incoming_version);
    end if;
    next_state := next_state || jsonb_build_object('balanceUpdatedAt', saved_version);
  end if;

  next_state := next_state || jsonb_build_object(
    'accountKind', 'demo',
    'login', p_login,
    'updatedAt', now_version
  );

  update public.demo_bridge_accounts
  set state = next_state, updated_at = now_version
  where login = p_login;

  return next_state;
end;
$$;

revoke all on function public.sync_demo_bridge_account(text, jsonb) from public, anon, authenticated;
grant execute on function public.sync_demo_bridge_account(text, jsonb) to service_role;
