export interface ProfileDto {
  registration: { name: string; email: string; registrationNumber: string | null; status: string };
  university: string | null;
  faculty: string | null;
  department: string | null;
  course: string | null;
  yearOfStudy: number | null;
  phone: string | null;
  expectedGraduation: string | null;
  isComplete: boolean;
}

export const TEXT_FIELDS = [
  ["university", "University"],
  ["faculty", "Faculty"],
  ["department", "Department"],
  ["course", "Course"],
] as const;

export interface ProfileFormState {
  university: string;
  faculty: string;
  department: string;
  course: string;
  yearOfStudy: string;
  phone: string;
  expectedGraduation: string;
}

export const toForm = (profile: ProfileDto): ProfileFormState => ({
  university: profile.university ?? "",
  faculty: profile.faculty ?? "",
  department: profile.department ?? "",
  course: profile.course ?? "",
  yearOfStudy: profile.yearOfStudy?.toString() ?? "",
  phone: profile.phone ?? "",
  expectedGraduation: profile.expectedGraduation ?? "",
});

type Change = string | number | null;

export function buildChanges(profile: ProfileDto, form: ProfileFormState) {
  const changes: Record<string, Change> = {};
  const errors: Record<string, string> = {};
  for (const [key] of TEXT_FIELDS) {
    const text = form[key].trim().replace(/\s+/g, " ");
    const value = text === "" ? null : text;
    if (value !== null && value.length < 2) errors[key] = "Enter at least 2 characters.";
    else if (value !== null && value.length > 150) errors[key] = "Use at most 150 characters.";
    else if (value !== profile[key]) changes[key] = value;
  }
  const yearText = form.yearOfStudy.trim();
  const year = yearText === "" ? null : Number(yearText);
  if (year !== null && (!Number.isInteger(year) || year < 1 || year > 7)) errors.yearOfStudy = "Choose a year from 1 to 7.";
  else if (year !== profile.yearOfStudy) changes.yearOfStudy = year;
  const phone = form.phone.trim() === "" ? null : form.phone.trim();
  if (phone !== profile.phone) changes.phone = phone;
  const graduation = form.expectedGraduation === "" ? null : form.expectedGraduation;
  if (graduation !== profile.expectedGraduation) changes.expectedGraduation = graduation;
  return { changes, errors };
}
