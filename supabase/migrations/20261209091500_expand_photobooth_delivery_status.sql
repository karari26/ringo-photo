alter table public.photobooth_sessions
  drop constraint if exists photobooth_sessions_delivery_status_check;

alter table public.photobooth_sessions
  add constraint photobooth_sessions_delivery_status_check
  check (
    delivery_status = any (
      array['pending', 'queued', 'delivered', 'failed', 'not_configured', 'sent']::text[]
    )
  );
