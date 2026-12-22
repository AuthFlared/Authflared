import type { ReactNode } from "react";
import { ArrowRight, Box, ExternalLink, Plus, ScrollText, Users } from "lucide-react";
import type { Page } from "@/app/routes";
import { Button, PageHeading, TextButton } from "@/components/ui";

export function DocumentationPage({ goTo }: { goTo: (page: Page) => void }) {
  return (
    <>
      <PageHeading title="Documentation" description="Integrate your applications with this identity realm." />
      <section className="docs-welcome">
        <div>
          <span className="docs-kicker">GET STARTED</span>
          <h2>Connect an application to your realm</h2>
          <p>Register an OAuth 2.0 or OpenID Connect client, then use the issuer URL to configure your application.</p>
          <Button icon={<Plus size={16} />} onClick={() => goTo("Clients")}>
            Register a client
          </Button>
        </div>
        <div className="docs-code">
          <div className="code-bar">
            <span />
            <span />
            <span />
            <small>OpenID discovery</small>
          </div>
          <pre>
            <code>
              {"GET /realms/{realm}/.well-known/openid-configuration\nHost: auth.acme.co\n\n"}
              <span>
                → issuer · authorization_endpoint
                <br />→ token_endpoint · jwks_uri
              </span>
            </code>
          </pre>
        </div>
      </section>
      <h2 className="docs-section-title">Explore the platform</h2>
      <section className="docs-grid">
        <DocsCard
          icon={<Box size={19} />}
          title="Clients & applications"
          text="Register OIDC and OAuth clients, set redirect URIs, and rotate credentials."
          action="Manage clients"
          onAction={() => goTo("Clients")}
        />
        <DocsCard
          icon={<Users size={19} />}
          title="Users & identities"
          text="Manage realm users, invitations, enrollment, and account status."
          action="View users"
          onAction={() => goTo("Users")}
        />
        <DocsCard
          icon={<ScrollText size={19} />}
          title="Audit log"
          text="See who signed in, what changed and where from, including failed attempts."
          action="Open audit log"
          onAction={() => goTo("Audit log")}
        />
      </section>
      <section className="docs-links">
        <h2>Reference</h2>
        <a href="/api/docs" target="_blank" rel="noreferrer">
          Authflared API reference <ExternalLink size={15} />
        </a>
        <a href="/api/openapi.json" target="_blank" rel="noreferrer">
          OpenAPI document (JSON) <ExternalLink size={15} />
        </a>
        <a href="https://openid.net/specs/openid-connect-discovery-1_0.html" target="_blank" rel="noreferrer">
          OpenID Connect Discovery <ExternalLink size={15} />
        </a>
        <a href="https://www.rfc-editor.org/rfc/rfc6749" target="_blank" rel="noreferrer">
          OAuth 2.0 Authorization Framework <ExternalLink size={15} />
        </a>
      </section>
    </>
  );
}

function DocsCard({
  icon,
  title,
  text,
  action,
  onAction,
}: {
  icon: ReactNode;
  title: string;
  text: string;
  action: string;
  onAction: () => void;
}) {
  return (
    <article className="panel docs-card">
      <span className="docs-card-icon" aria-hidden="true">
        {icon}
      </span>
      <h3>{title}</h3>
      <p>{text}</p>
      <TextButton onClick={onAction}>
        {action} <ArrowRight size={14} />
      </TextButton>
    </article>
  );
}
