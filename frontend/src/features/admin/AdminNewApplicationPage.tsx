import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../../api/http";
import { Field } from "../../components/Field";
import { messageFor } from "../../lib/errors";
import type { AdminApplicationDto } from "./applications";

interface StudentOption { id: string; name: string; registrationNumber: string | null }

export function AdminNewApplicationPage() {
  const navigate = useNavigate();
  const client = useQueryClient();
  const [search, setSearch] = useState("");
  const [submittedSearch, setSubmittedSearch] = useState("");
  const [studentId, setStudentId] = useState("");
  const [organizationId, setOrganizationId] = useState("");
  const students = useQuery({
    queryKey: ["lookups", "students", submittedSearch],
    queryFn: () => api<{ items: StudentOption[] }>("GET", "/api/v1/lookups/students", {
      query: { search: submittedSearch || undefined, limit: 20 },
    }),
  });
  const organizations = useQuery({
    queryKey: ["lookups", "organizations"],
    queryFn: () => api<{ items: { id: string; name: string }[] }>("GET", "/api/v1/lookups/organizations"),
  });
  const create = useMutation({
    mutationFn: () => api<AdminApplicationDto>("POST", "/api/v1/admin/applications", {
      body: { studentId, organizationId },
    }),
    onSuccess: async (created) => {
      await client.invalidateQueries({ queryKey: ["admin", "applications"] });
      navigate(`/app/admin/applications/${created.id}`);
    },
  });
  return (
    <section>
      <h1>Create an application for a student</h1>
      <form className="form-narrow" onSubmit={(event: FormEvent) => {
        event.preventDefault();
        if (studentId && organizationId) create.mutate();
      }}>
        <Field id="student-search" label="Find a student" hint="Search by name or registration number.">
          <input id="student-search" value={search} onChange={(event) => setSearch(event.target.value)} />
        </Field>
        <button type="button" onClick={() => setSubmittedSearch(search.trim())}>Search</button>
        <Field id="student" label="Student">
          <select id="student" value={studentId} onChange={(event) => setStudentId(event.target.value)}>
            <option value="">Choose a student</option>
            {students.data?.items.map((item) => (
              <option key={item.id} value={item.id}>{item.name}{item.registrationNumber ? ` (${item.registrationNumber})` : ""}</option>
            ))}
          </select>
        </Field>
        <Field id="organization" label="Organization">
          <select id="organization" value={organizationId} onChange={(event) => setOrganizationId(event.target.value)}>
            <option value="">Choose an organization</option>
            {organizations.data?.items.map((item) => (
              <option key={item.id} value={item.id}>{item.name}</option>
            ))}
          </select>
        </Field>
        {create.isError && <p role="alert" className="alert">{messageFor(create.error)}</p>}
        <button type="submit" disabled={!studentId || !organizationId || create.isPending}>
          {create.isPending ? "Creating…" : "Create application"}
        </button>
      </form>
    </section>
  );
}
