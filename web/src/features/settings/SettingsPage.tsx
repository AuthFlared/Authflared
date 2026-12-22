import { useEffect, useRef, useState } from "react";
import { Check, Fingerprint, LockKeyhole, ShieldCheck } from "lucide-react";
import type { ApiResult } from "@/api/result";
import { Button, DetailRow, PageHeading, SelectField, SettingRow, SettingsCard, Switch } from "@/components/ui";
import { RealmBrandingCard } from "@/features/realms/RealmBrandingCard";
import { RealmLifecycleCard } from "@/features/realms/RealmLifecycleCard";
import { realmAuthorizeUrl, realmIssuer, useRealm, type Realm } from "@/features/realms/realm";
import { SigningKeysCard } from "@/features/signing-keys/SigningKeysCard";
import type { UpdateRealmInput } from "@/features/realms/useRealms";

const settingsSections = [
  { id: "security", label: "Security" },
  { id: "sessions", label: "Sessions" },
  { id: "signing-keys", label: "Signing keys" },
  { id: "branding", label: "Realm branding" },
  { id: "realm-info", label: "Realm details" },
  { id: "lifecycle", label: "Danger zone" },
];

const IDLE_OPTIONS = [1800, 3600, 14400, 28800];
const TOKEN_OPTIONS = [300, 900, 1800, 3600];
const describeSeconds = (seconds: number) =>
  seconds % 3600 === 0
    ? `${seconds / 3600} hour${seconds === 3600 ? "" : "s"}`
    : seconds % 60 === 0
      ? `${seconds / 60} minutes`
      : `${seconds} seconds`;
// The presets, plus the realm's current value when it is something else (set through the API).
const lifetimeOptions = (presets: number[], current: number) =>
  (presets.includes(current) ? presets : [...presets, current].sort((a, b) => a - b)).map((seconds) => (
    <option key={seconds} value={seconds}>
      {describeSeconds(seconds)}
    </option>
  ));
type SettingsPageProps = {
  onUpdateRealm: (patch: UpdateRealmInput) => Promise<ApiResult<Realm>>;
  onDeleteRealm: () => Promise<ApiResult<null>>;
};

export function SettingsPage({ onUpdateRealm, onDeleteRealm }: SettingsPageProps) {
  const realm = useRealm();
  const data = realm.data;
  const [activeSection, setActiveSection] = useState(settingsSections[0].id);
  // A clicked nav item stays highlighted while its smooth scroll runs, even if the page can't bring it to the top.
  const pinnedUntil = useRef(0);
  const jumpTo = (id: string) => {
    pinnedUntil.current = Date.now() + 1000;
    setActiveSection(id);
  };
  const [mfa, setMfa] = useState(data.requireMfa);
  const [idleTimeout, setIdleTimeout] = useState(String(data.sessionIdleTimeout));
  const [tokenLifetime, setTokenLifetime] = useState(String(data.accessTokenTtl));
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const markDirty = () => {
    setDirty(true);
    setStatus(null);
  };
  const change =
    <T,>(setter: (value: T) => void) =>
    (value: T) => {
      setter(value);
      markDirty();
    };

  // Highlight the section at the top of the viewport. The last section can never reach the top
  // of a short page, so at the bottom of a scrollable page the last section wins.
  useEffect(() => {
    const updateActive = () => {
      if (Date.now() < pinnedUntil.current) return;
      const scrollable = document.documentElement.scrollHeight > window.innerHeight + 4;
      if (scrollable && window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4) {
        setActiveSection(settingsSections[settingsSections.length - 1].id);
        return;
      }
      let current = settingsSections[0].id;
      for (const { id } of settingsSections) {
        const element = document.getElementById(id);
        if (element && element.getBoundingClientRect().top <= 140) current = id;
      }
      setActiveSection(current);
    };
    updateActive();
    window.addEventListener("scroll", updateActive, { passive: true });
    return () => window.removeEventListener("scroll", updateActive);
  }, []);

  // Browsers jump to #anchors before React renders the section, so scroll to it once mounted.
  useEffect(() => {
    const id = window.location.hash.slice(1);
    if (id) document.getElementById(id)?.scrollIntoView();
  }, []);

  const save = async () => {
    setSaving(true);
    const result = await onUpdateRealm({
      requireMfa: mfa,
      sessionIdleTimeout: Number(idleTimeout),
      accessTokenTtl: Number(tokenLifetime),
    });
    setSaving(false);
    if (result.ok) {
      setDirty(false);
      setStatus({ tone: "ok", text: "Settings saved" });
    } else setStatus({ tone: "error", text: Object.values(result.fields)[0] ?? result.message });
  };

  return (
    <>
      <PageHeading title="Realm settings" description="Configure sign-in requirements, sessions, and branding." />
      <div className="settings-layout">
        <nav className="settings-nav" aria-label="Settings sections">
          {settingsSections.map(({ id, label }) => (
            <a
              key={id}
              href={`#${id}`}
              className={activeSection === id ? "settings-nav-active" : undefined}
              aria-current={activeSection === id ? "location" : undefined}
              onClick={() => jumpTo(id)}
            >
              {label}
            </a>
          ))}
        </nav>
        <div className="settings-content">
          <SettingsCard
            id="security"
            title="Sign-in security"
            description="Choose how users verify their identity."
            icon={<ShieldCheck size={19} />}
          >
            <SettingRow
              title="Require multi-factor authentication"
              description="Ask users for a second factor at each sign-in."
              control={<Switch label="Require multi-factor authentication" checked={mfa} onChange={change(setMfa)} />}
            />
          </SettingsCard>
          <SettingsCard
            id="sessions"
            title="Session lifetime"
            description="Limit how long credentials remain valid."
            icon={<LockKeyhole size={19} />}
          >
            <SettingRow
              title="Session idle timeout"
              description="End inactive sessions after this period."
              control={
                <SelectField
                  label="Session idle timeout"
                  value={idleTimeout}
                  onChange={(event) => change(setIdleTimeout)(event.target.value)}
                >
                  {lifetimeOptions(IDLE_OPTIONS, data.sessionIdleTimeout)}
                </SelectField>
              }
            />
            <SettingRow
              title="Access token lifetime"
              description="How long an access token can be used."
              control={
                <SelectField
                  label="Access token lifetime"
                  value={tokenLifetime}
                  onChange={(event) => change(setTokenLifetime)(event.target.value)}
                >
                  {lifetimeOptions(TOKEN_OPTIONS, data.accessTokenTtl)}
                </SelectField>
              }
            />
          </SettingsCard>
          <SigningKeysCard key={`keys-${realm.id}`} realm={realm} onSave={onUpdateRealm} />
          <RealmBrandingCard key={realm.id} realm={realm} onSave={onUpdateRealm} />
          <SettingsCard
            id="realm-info"
            title="Realm details"
            description="Identifiers used by your applications."
            icon={<Fingerprint size={19} />}
          >
            <DetailRow label="Realm name" value={realm.id} />
            <DetailRow label="Realm ID" value={data.id} />
            <DetailRow label="Issuer URL" value={realmIssuer(realm)} />
            <DetailRow label="Authorization endpoint" value={realmAuthorizeUrl(realm)} />
            <DetailRow
              label="Created"
              value={new Date(data.createdAt).toLocaleDateString("en-US", {
                year: "numeric",
                month: "short",
                day: "2-digit",
              })}
            />
          </SettingsCard>
          <div className="settings-save">
            <span role="status" aria-live="polite" className={status?.tone === "error" ? "settings-error" : undefined}>
              {status?.text ?? (dirty ? "You have unsaved changes." : "All changes saved.")}
            </span>
            <Button icon={<Check size={15} />} disabled={!dirty || saving} onClick={() => void save()}>
              {saving ? "Saving…" : "Save changes"}
            </Button>
          </div>
          <RealmLifecycleCard
            realm={realm}
            onSetStatus={(next) => onUpdateRealm({ status: next })}
            onDelete={onDeleteRealm}
          />
        </div>
      </div>
    </>
  );
}
