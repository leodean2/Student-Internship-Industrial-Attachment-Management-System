import { useState } from "react";
import { Field } from "./Field";

interface ReasonFormProps {
  label: string;
  confirmLabel: string;
  minLength?: number;
  maxLength?: number;
  pending?: boolean;
  onConfirm: (reason: string) => void;
  onBack: () => void;
}

export function ReasonForm({
  label,
  confirmLabel,
  minLength = 10,
  maxLength = 500,
  pending,
  onConfirm,
  onBack,
}: ReasonFormProps) {
  const [value, setValue] = useState("");
  const trimmed = value.trim();
  const tooShort = trimmed.length < minLength;
  return (
    <form
      className="card form-narrow"
      onSubmit={(event) => {
        event.preventDefault();
        if (!tooShort) onConfirm(trimmed);
      }}
    >
      <Field
        id="reason"
        label={label}
        hint={`${minLength} to ${maxLength} characters.`}
        error={value !== "" && tooShort ? `Enter at least ${minLength} characters.` : undefined}
      >
        <textarea
          id="reason"
          value={value}
          maxLength={maxLength}
          onChange={(event) => setValue(event.target.value)}
        />
      </Field>
      <div className="actions">
        <button
          type="submit"
          className="danger"
          disabled={tooShort || pending}
        >
          {confirmLabel}
        </button>
        <button type="button" onClick={onBack}>Back</button>
      </div>
    </form>
  );
}
