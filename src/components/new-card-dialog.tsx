import { Button, Dialog, Input } from "tstack-ui-kit";
import { useState } from "react";

export interface NewCardDialogProps {
  readonly busy: boolean;
  readonly errorNotice: string | null;
  readonly onCancel: () => void;
  readonly onCreate: (title: string) => Promise<void>;
}

export function NewCardDialog({ busy, errorNotice, onCancel, onCreate }: NewCardDialogProps): React.JSX.Element {
  const [title, setTitle] = useState("");

  function submitForm(formEvt: React.FormEvent<HTMLFormElement>): void {
    formEvt.preventDefault();
    const trimmed = title.trim();
    if (trimmed === "" || busy) {
      return;
    }
    void onCreate(trimmed);
  }

  function handleOpenChange(open: boolean): void {
    if (!open && !busy) {
      onCancel();
    }
  }

  const footer = (
    <>
      <Button variant="outline" onClick={onCancel} disabled={busy}>
        Cancel
      </Button>
      <Button type="submit" form="new-card-form" disabled={busy || title.trim() === ""}>
        Create card
      </Button>
    </>
  );

  return (
    <Dialog open={true} onOpenChange={handleOpenChange} title="New card" footer={footer}>
      <form id="new-card-form" onSubmit={submitForm} className="flex flex-col gap-3">
        <label htmlFor="new-card-title" className="text-sm font-medium">
          Title
        </label>
        <Input
          id="new-card-title"
          autoFocus
          placeholder="Card title"
          value={title}
          onChange={(changeEvt) => {
            setTitle(changeEvt.currentTarget.value);
          }}
          disabled={busy}
        />
        {errorNotice !== null ? <p className="text-xs text-destructive">{errorNotice}</p> : null}
      </form>
    </Dialog>
  );
}
