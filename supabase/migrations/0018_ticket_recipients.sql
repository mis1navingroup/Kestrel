-- Everyone an email in the ticket was addressed to (To and Cc), for filters such as "sent to this HOD".
alter table public.tickets add column if not exists recipients text[] not null default '{}';
create index if not exists tickets_recipients_idx on public.tickets using gin (recipients);
