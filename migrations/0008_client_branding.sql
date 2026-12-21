-- Per-client sign-in page design (layout, light/dark, hero image, logo, accent). NULL means "use the realm's design", which is
-- what every existing client keeps. The application validates the JSON on the way in and again on the way out
-- (schemas/client.ts ClientBrandingSchema); the CHECK only guarantees it parses.
ALTER TABLE clients ADD COLUMN branding TEXT CHECK (branding IS NULL OR json_valid(branding));
