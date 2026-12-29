import { useState, type ChangeEvent, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { api } from "../api/http";
import { Field } from "../components/Field";
import { fieldErrors, messageFor } from "../lib/errors";

const EMPTY = { name: "", email: "", registrationNumber: "", password: "", confirm: "" };
type FormState = typeof EMPTY;

export function RegisterPage() {
  const [form, setForm] = useState<FormState>(EMPTY);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(false);
  const bind = (key: keyof FormState) => ({
    id: key,
    value: form[key],
    onChange: (event: ChangeEvent<HTMLInputElement>) =>
      setForm((previous) => ({ ...previous, [key]: event.target.value })),
  });

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setFormError(null);
    const problems: Record<string, string> = {};
    if (form.name.trim().length < 2) problems.name = "Enter your full name.";
    if (!form.email.trim()) problems.email = "Enter your email address.";
    if (!form.registrationNumber.trim()) problems.registrationNumber = "Enter your registration number.";
    if (!form.password) problems.password = "Choose a password.";
    if (form.password !== form.confirm) problems.confirm = "Passwords do not match.";
    setErrors(problems);
    if (Object.keys(problems).length > 0) return;
    setSubmitting(true);
    try {
      await api("POST", "/api/v1/auth/register", {
        auth: false,
        body: {
          name: form.name.trim(),
          email: form.email.trim(),
          registrationNumber: form.registrationNumber.trim(),
          password: form.password,
        },
      });
      setDone(true);
    } catch (error) {
      setErrors(fieldErrors(error));
      setFormError(messageFor(error));
    } finally {
      setSubmitting(false);
    }
  }

  if (done) {
    return (
      <main className="page-message">
        <h1>Check your email</h1>
        <p>We sent a link to verify your email address. After that, your registration is reviewed before you can sign in.</p>
        <Link to="/login">Back to sign in</Link>
      </main>
    );
  }

  return (
    <main className="form-page">
      <h1>Create a student account</h1>
      <form onSubmit={(event) => void handleSubmit(event)} noValidate>
        <Field id="name" label="Full name" error={errors.name}><input {...bind("name")} autoComplete="name" /></Field>
        <Field id="email" label="Email" error={errors.email}><input {...bind("email")} type="email" autoComplete="email" /></Field>
        <Field id="registrationNumber" label="Registration number" error={errors.registrationNumber} hint="For example CIT-221-029/2023">
          <input {...bind("registrationNumber")} autoComplete="off" />
        </Field>
        <Field id="password" label="Password" error={errors.password}><input {...bind("password")} type="password" autoComplete="new-password" /></Field>
        <Field id="confirm" label="Confirm password" error={errors.confirm}><input {...bind("confirm")} type="password" autoComplete="new-password" /></Field>
        {formError && <p role="alert" className="alert">{formError}</p>}
        <button type="submit" disabled={submitting}>{submitting ? "Creating account…" : "Create account"}</button>
      </form>
      <p>Already registered? <Link to="/login">Sign in</Link></p>
    </main>
  );
}
