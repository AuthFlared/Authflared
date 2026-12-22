import { useRef, useState } from "react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Dialog } from "@/components/Dialog";
import { Button, SecretBox } from "@/components/ui";
import type { ApiResult } from "@/api/result";
import type { Client, ClientWithSecret } from "./useClients";

/** Asks, replaces the secret, then shows the new one. It is only ever shown here, so closing the question must not lose it. */
export function RotateSecretDialog({
  client,
  onRotate,
  onClose,
}: {
  client: Client;
  onRotate: () => Promise<ApiResult<ClientWithSecret>>;
  onClose: () => void;
}) {
  const [secret, setSecret] = useState<string | null>(null);
  const rotated = useRef(false);

  if (secret !== null)
    return (
      <Dialog title="New client secret" onClose={onClose}>
        <div className="dialog-form">
          <p className="form-success" role="status">
            Secret rotated for {client.name}.
          </p>
          <SecretBox label="Client secret" value={secret} note="Copy it now. It won't be shown again." warn />
          <div className="dialog-actions">
            <Button onClick={onClose}>Done</Button>
          </div>
        </div>
      </Dialog>
    );
  return (
    <ConfirmDialog
      title={`Rotate secret for ${client.name}?`}
      confirmLabel="Rotate secret"
      onClose={() => {
        if (!rotated.current) onClose();
      }}
      onConfirm={async () => {
        const result = await onRotate();
        if (result.ok && result.value.secret) {
          rotated.current = true;
          setSecret(result.value.secret);
        }
        return result;
      }}
    >
      The current secret stops working immediately. Update everything that uses it with the new secret.
    </ConfirmDialog>
  );
}
