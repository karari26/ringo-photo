alter table public.photobooth_sessions
  add column if not exists full_name text,
  add column if not exists email text,
  add column if not exists telegram_username text,
  add column if not exists message text,
  add column if not exists consent boolean not null default false,
  add column if not exists final_photo_path text;

create unique index if not exists photobooth_sessions_final_photo_path_key
  on public.photobooth_sessions (final_photo_path);

notify pgrst, 'reload schema';
