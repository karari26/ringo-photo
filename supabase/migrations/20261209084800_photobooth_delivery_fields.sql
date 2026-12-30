alter table public.photobooth_sessions
  add column if not exists email text,
  add column if not exists customer_email text,
  add column if not exists delivery_status text not null default 'pending',
  add column if not exists deliver_status text,
  add column if not exists email_delivery_status text not null default 'pending',
  add column if not exists email_delivery_error text,
  add column if not exists n8n_triggered_at timestamptz,
  add column if not exists n8n_response_status integer,
  add column if not exists email_delivered_at timestamptz;

update public.photobooth_sessions
set email = coalesce(email, customer_email),
    customer_email = coalesce(customer_email, email)
where email is null or customer_email is null;

notify pgrst, 'reload schema';
