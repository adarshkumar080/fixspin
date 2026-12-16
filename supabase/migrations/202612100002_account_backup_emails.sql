CREATE TABLE public.profile_contact_emails (
  user_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  email text NOT NULL CHECK (char_length(email) <= 254),
  email_normalized text NOT NULL UNIQUE
    CHECK (email_normalized = lower(trim(email)))
    CHECK (email_normalized ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),
  verification_token_hash text,
  verification_expires_at timestamptz,
  verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  CHECK (
    (verified_at IS NOT NULL AND verification_token_hash IS NULL AND verification_expires_at IS NULL)
    OR
    (verified_at IS NULL AND verification_token_hash IS NOT NULL AND verification_expires_at IS NOT NULL)
  )
);

ALTER TABLE public.profile_contact_emails ENABLE ROW LEVEL SECURITY;

CREATE POLICY profile_contact_emails_select_own
  ON public.profile_contact_emails FOR SELECT
  TO authenticated
  USING (user_id = auth.uid());

REVOKE ALL ON public.profile_contact_emails FROM anon, authenticated;
GRANT SELECT ON public.profile_contact_emails TO authenticated;
GRANT ALL ON public.profile_contact_emails TO service_role;

CREATE TRIGGER trg_profile_contact_emails_updated_at
  BEFORE UPDATE ON public.profile_contact_emails
  FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

CREATE OR REPLACE FUNCTION public.guard_profile_contact_email()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
BEGIN
  IF NEW.email_normalized = lower(trim((
    SELECT email FROM auth.users WHERE id = NEW.user_id
  ))) THEN
    RAISE EXCEPTION 'CONFLICT: Backup email must differ from the account sign-in email'
      USING ERRCODE = '23505';
  END IF;

  IF EXISTS (
    SELECT 1 FROM auth.users
    WHERE lower(trim(email)) = NEW.email_normalized AND id <> NEW.user_id
  ) THEN
    RAISE EXCEPTION 'CONFLICT: Backup email is already a sign-in email'
      USING ERRCODE = '23505';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_guard_profile_contact_email
  BEFORE INSERT OR UPDATE OF email, email_normalized ON public.profile_contact_emails
  FOR EACH ROW EXECUTE FUNCTION public.guard_profile_contact_email();

CREATE OR REPLACE FUNCTION public.prevent_primary_email_collision()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.email IS NOT NULL AND EXISTS (
    SELECT 1
    FROM public.profile_contact_emails
    WHERE email_normalized = lower(trim(NEW.email))
  ) THEN
    RAISE EXCEPTION 'CONFLICT: Sign-in email is already registered as a backup contact'
      USING ERRCODE = '23505';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_prevent_primary_email_collision_insert
  BEFORE INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.prevent_primary_email_collision();

CREATE TRIGGER trg_prevent_primary_email_collision_update
  BEFORE UPDATE OF email ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.prevent_primary_email_collision();
