import { describe, expect, it } from "vitest";
import { buildChanges, toForm, type ProfileDto } from "./profileForm";

const profile: ProfileDto = {
  registration: { name: "A", email: "a@example.test", registrationNumber: "CIT-1", status: "CONFIRMED" },
  university: "MMU",
  faculty: null,
  department: null,
  course: "IT",
  yearOfStudy: 3,
  phone: "+254712345678",
  expectedGraduation: "2028-12-01",
  isComplete: false,
};

describe("buildChanges", () => {
  it("sends nothing when unchanged", () => {
    expect(buildChanges(profile, toForm(profile))).toEqual({ changes: {}, errors: {} });
  });

  it("sends only changed fields and blanks as null", () => {
    const form = { ...toForm(profile), course: "  Computer   Science ", yearOfStudy: "", phone: "0722000111" };
    expect(buildChanges(profile, form).changes).toEqual({
      course: "Computer Science",
      yearOfStudy: null,
      phone: "0722000111",
    });
  });

  it("reports invalid values without sending them", () => {
    const result = buildChanges(profile, { ...toForm(profile), course: "X", yearOfStudy: "9" });
    expect(result.errors).toMatchObject({ course: expect.any(String), yearOfStudy: expect.any(String) });
    expect(result.changes).toEqual({});
  });
});
