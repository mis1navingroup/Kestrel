-- 1. Per-organization settings, changed through the server only.
--    simple_desk: list shows unresolved only, a team reply resolves, a subject ending in ".." closes the thread, dashboard by type.
--    dashboard_types: ticket type ids shown as boxes.
alter table public.organizations add column if not exists settings jsonb not null default '{}'::jsonb;

-- 2. A closed thread: later emails are stored on the ticket but never reopen it.
alter table public.tickets add column if not exists thread_closed_at timestamptz;

-- 3. Admins who may open more than one organization, and the one they have open now. Server-managed.
create table if not exists public.org_access (
  profile_id uuid not null references public.profiles (id) on delete cascade,
  org_id     uuid not null references public.organizations (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (profile_id, org_id)
);
alter table public.org_access enable row level security; -- no policies: nobody reaches it from the browser
revoke all on public.org_access from anon, authenticated;
alter table public.profiles add column if not exists active_org_id uuid references public.organizations (id) on delete set null;

-- Every org policy goes through this: the open organization if access to it was granted, else the person's own.
create or replace function public.current_org()
returns uuid language sql stable security definer set search_path = public
as $$
  select coalesce(
    (select a.org_id from public.org_access a where a.profile_id = p.id and a.org_id = p.active_org_id and p.role = 'admin'),
    p.org_id)
  from public.profiles p where p.id = auth.uid()
$$;

-- 4. Nobody signed in can move themselves between organizations, and only admins change roles or disable logins.
--    (The server's own key has no auth.uid() and is not limited.)
create or replace function public.guard_profile_access()
returns trigger language plpgsql security definer set search_path = public
as $$
begin
  if auth.uid() is null then return new; end if;
  if new.org_id is distinct from old.org_id or new.active_org_id is distinct from old.active_org_id then
    raise exception 'Organization access is changed by the server only';
  end if;
  if (new.role is distinct from old.role or new.is_active is distinct from old.is_active) and not public.is_admin() then
    raise exception 'Only admins can change access';
  end if;
  return new;
end $$;
drop trigger if exists trg_profiles_guard on public.profiles;
create trigger trg_profiles_guard before update on public.profiles for each row execute function public.guard_profile_access();

-- Your own row stays editable (your name) while another organization is open.
drop policy if exists profiles_org on public.profiles;
create policy profiles_org on public.profiles as restrictive for all to authenticated
  using (org_id = public.current_org() or id = auth.uid()) with check (org_id = public.current_org() or id = auth.uid());

