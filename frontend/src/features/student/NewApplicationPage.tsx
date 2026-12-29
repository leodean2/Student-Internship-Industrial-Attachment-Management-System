import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../../api/http";
import { Field } from "../../components/Field";
import { messageFor } from "../../lib/errors";
import type { ApplicationDto } from "./applications";

export function NewApplicationPage() {
  const navigate = useNavigate();
  const client = useQueryClient();
  const [organizationId, setOrganizationId] = useState("");
  const organizations = useQuery({
    queryKey: ["lookups", "organizations"],
    queryFn: () => api<{ items: { id: string; name: string }[] }>("GET", "/api/v1/lookups/organizations"),
  });
  const create = useMutation({
    mutationFn: () => api<ApplicationDto>("POST", "/api/v1/applications", { body: { organizationId } }),
    onSuccess: async (created) => {
      await client.invalidateQueries({ queryKey: ["student"] });
      navigate(`/app/student/applications/${created.id}`);
    },
  });
  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (organizationId) create.mutate();
  }

  return (
    <section>
      <h1>New application</h1>
      {organizations.isPending && <p role="status">Loading organizations…</p>}
      {organizations.isError && <p role="alert">{messageFor(organizations.error)}</p>}
      {organizations.isSuccess && (
        <form onSubmit={handleSubmit} className="form-narrow">
          <Field id="organization" label="Organization">
            <select id="organization" value={organizationId} onChange={(event) => setOrganizationId(event.target.value)}>
              <option value="">Choose an organization</option>
              {organizations.data.items.map((item) => (
                <option key={item.id} value={item.id}>{item.name}</option>
              ))}
            </select>
          </Field>
          {create.isError && <p role="alert" className="alert">{messageFor(create.error)}</p>}
          <button type="submit" disabled={!organizationId || create.isPending}>
            {create.isPending ? "Creating…" : "Create draft"}
          </button>
        </form>
      )}
    </section>
  );
}
