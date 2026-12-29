import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { api } from "../../api/http";
import { Field } from "../../components/Field";
import { StatusBadge } from "../../components/StatusBadge";
import { fieldErrors, messageFor } from "../../lib/errors";
import { TEXT_FIELDS, buildChanges, toForm, type ProfileDto, type ProfileFormState } from "./profileForm";

const PROFILE_KEY = ["student", "profile"];

export function ProfilePage() {
  const client = useQueryClient();
  const query = useQuery({
    queryKey: PROFILE_KEY,
    queryFn: () => api<ProfileDto>("GET", "/api/v1/students/me/profile"),
  });
  const [form, setForm] = useState<ProfileFormState | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: (changes: Record<string, string | number | null>) =>
      api<ProfileDto>("PATCH", "/api/v1/students/me/profile", { body: changes }),
    onSuccess: (saved) => {
      client.setQueryData(PROFILE_KEY, saved);
      setForm(toForm(saved));
      setErrors({});
      setNotice("Profile saved.");
    },
    onError: (error) => {
      setErrors(fieldErrors(error));
      setNotice(null);
    },
  });

  if (query.isPending) return <p role="status">Loading…</p>;
  if (query.isError) return <p role="alert">{messageFor(query.error)}</p>;

  const profile = query.data;
  const current = form ?? toForm(profile);
  const bind = (key: keyof ProfileFormState) => ({
    id: key,
    value: current[key],
    onChange: (event: { target: { value: string } }) =>
      setForm((previous) => ({ ...(previous ?? toForm(profile)), [key]: event.target.value })),
  });

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setNotice(null);
    const result = buildChanges(profile, current);
    setErrors(result.errors);
    if (Object.keys(result.errors).length > 0) return;
    if (Object.keys(result.changes).length === 0) {
      setNotice("No changes to save.");
      return;
    }
    save.mutate(result.changes);
  }

  return (
    <section>
      <h1>
        Profile <StatusBadge label={profile.isComplete ? "Complete" : "Incomplete"} tone={profile.isComplete ? "success" : "warning"} />
      </h1>
      <dl className="pairs card">
        <div><dt>Name</dt><dd>{profile.registration.name}</dd></div>
        <div><dt>Email</dt><dd>{profile.registration.email}</dd></div>
        <div><dt>Registration number</dt><dd>{profile.registration.registrationNumber ?? "—"}</dd></div>
      </dl>
      <form onSubmit={handleSubmit} noValidate className="form-narrow">
        {TEXT_FIELDS.map(([key, label]) => (
          <Field key={key} id={key} label={label} error={errors[key]}>
            <input {...bind(key)} />
          </Field>
        ))}
        <Field id="yearOfStudy" label="Year of study" error={errors.yearOfStudy}>
          <select {...bind("yearOfStudy")}>
            <option value="">Not set</option>
            {[1, 2, 3, 4, 5, 6, 7].map((year) => <option key={year} value={year}>Year {year}</option>)}
          </select>
        </Field>
        <Field id="phone" label="Phone" error={errors.phone}>
          <input {...bind("phone")} inputMode="tel" />
        </Field>
        <Field id="expectedGraduation" label="Expected graduation" error={errors.expectedGraduation}>
          <input {...bind("expectedGraduation")} type="date" />
        </Field>
        {save.isError && <p role="alert" className="alert">{messageFor(save.error)}</p>}
        {notice && <p role="status">{notice}</p>}
        <button type="submit" disabled={save.isPending}>{save.isPending ? "Saving…" : "Save changes"}</button>
      </form>
    </section>
  );
}
