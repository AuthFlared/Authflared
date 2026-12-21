-- The realm's default sign-in page design: layout (centered or a vertical split with an image), light/dark mode, and the
-- hero image, headline and tagline of the split layout. JSON, the same shape as clients.branding without the logo and accent
-- color (those are columns of their own). NULL is the plain centered card the realm always had. A client's own branding is
-- laid over this field by field.
ALTER TABLE realms ADD COLUMN branding TEXT;
