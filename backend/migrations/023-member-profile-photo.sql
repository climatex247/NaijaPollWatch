ALTER TABLE public.member_profiles
ADD COLUMN IF NOT EXISTS profile_photo_key TEXT;
