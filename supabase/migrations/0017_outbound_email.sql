-- Emails the team starts (New > Email), as Freshdesk's "Outbound email" source.
alter type public.ticket_channel add value if not exists 'outbound_email';
